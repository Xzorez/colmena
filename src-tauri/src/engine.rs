//! The heart of Colmena: the board, the scheduler, agent terminals and landing.

use crate::git::{self, git};
use crate::model::*;
use anyhow::{anyhow, bail, Context, Result};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const SCROLL_CAP: usize = 400_000;
const IDLE_SECS: u64 = 45;
const STALL_SECS: u64 = 90;
/// How long an agent that ran out of quota is left aside.
const AGENT_OUT_SECS: u64 = 5 * 3600;
const FALLBACK_AGENT: &str = "claude";
/// Terminal id of the always-open orchestrator chat. Not a task.
pub const CHAT: &str = "orquestador";

struct Live {
    epoch: u64,
    killer: Box<dyn ChildKiller + Send + Sync>,
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    last_output: Instant,
    idle_flagged: bool,
    stall_checked: bool,
    events_offset: u64,
    /// When it started (unix seconds), to read only the agent's errors from then on.
    since: u64,
}

#[derive(Default)]
struct Inner {
    project: Option<PathBuf>,
    board: Board,
    needs: Vec<Need>,
    planning: bool,
    landing: Option<String>,
    live: HashMap<String, Live>,
    scroll: HashMap<String, String>,
    log: Vec<LogLine>,
    epoch: u64,
    last_tick: Option<Instant>,
    ticks: u64,
    /// Tasks whose usage should be read again.
    usage_queue: Vec<String>,
    /// The orchestrator chat is answering a message: main may be half edited.
    chat_busy: bool,
    /// When the chat process started and whether it resumed an old session.
    chat_started: Option<(Instant, bool)>,
    /// The game opened with the "Jugar" button.
    play: Option<std::process::Child>,
    /// Something important happened that the orchestrator chat should tell the user about.
    chat_alert_at: Option<Instant>,
    /// Last time the user typed in the orchestrator chat.
    chat_input_at: Option<Instant>,
    /// The chat has answered a message since it started: no start-up dialog is on screen.
    chat_ready: bool,
    /// Assets being generated from the gallery.
    assets_running: u32,
    /// Important news waiting to be shown as a desktop notification, and since when.
    desktop: Vec<String>,
    desktop_at: Option<Instant>,
    /// An install was postponed (exit code INSTALL_LATER) and a retry is scheduled.
    install_retry: bool,
    /// The inbox file of the objective the planner is working on: removed only when the
    /// plan is on the board (or failed), so a restart while planning does not lose it.
    planning_file: Option<PathBuf>,
}

/// Inbox objectives being planned wait here; back to the inbox if Colmena stopped mid-plan.
const PLANNING_DIR: &str = "planificando";

/// Exit code (EX_TEMPFAIL) an install script uses to say "not now, try again later", for
/// example because the app is open. Colmena does not count it as installed and retries.
const INSTALL_LATER: i32 = 75;
const INSTALL_RETRY: Duration = Duration::from_secs(120);

impl Inner {
    fn task(&self, id: &str) -> Option<&Task> {
        self.board.tasks.iter().find(|t| t.id == id)
    }
    fn task_mut(&mut self, id: &str) -> Option<&mut Task> {
        self.board.tasks.iter_mut().find(|t| t.id == id)
    }
    fn title(&self, id: &str) -> String {
        self.task(id).map(|t| t.title.clone()).unwrap_or_else(|| id.into())
    }
    fn set_status(&mut self, id: &str, status: Status, note: &str) {
        if let Some(t) = self.task_mut(id) {
            t.status = status;
            t.note = note.into();
        }
    }
    /// Adds a need unless one of the same kind is already open for that task.
    fn need(&mut self, task_id: Option<&str>, kind: &str, message: String) -> bool {
        if self
            .needs
            .iter()
            .any(|n| n.kind == kind && n.task_id.as_deref() == task_id)
        {
            return false;
        }
        self.notify(message.clone());
        self.needs.push(Need {
            id: uuid::Uuid::new_v4().to_string(),
            task_id: task_id.map(String::from),
            kind: kind.into(),
            message,
            at: now(),
        });
        true
    }
    fn clear_needs(&mut self, task_id: &str) {
        self.needs.retain(|n| n.task_id.as_deref() != Some(task_id));
    }
    fn total_cost(&self) -> f64 {
        self.board.tasks.iter().map(|t| t.usage.cost).sum()
    }
    fn log(&mut self, text: impl Into<String>) {
        self.log.push(LogLine { at: now(), text: text.into() });
        let excess = self.log.len().saturating_sub(300);
        self.log.drain(..excess);
    }
    /// Tells the orchestrator chat about something. It reads the notes with the user's next message;
    /// with `alert`, Colmena also asks it to report them as soon as it is free.
    fn chat_note(&mut self, text: impl AsRef<str>, alert: bool) {
        let Some(p) = &self.project else { return };
        let line = format!("- {} {}\n", chrono::Local::now().format("%H:%M"), text.as_ref());
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(chat_news(p)) {
            let _ = f.write_all(line.as_bytes());
        }
        if alert {
            self.notify(text.as_ref().to_string());
            if self.chat_alert_at.is_none() {
                self.chat_alert_at = Some(Instant::now());
            }
        }
    }
    /// Queues a desktop notification (sent by the monitor, grouped, only while Colmena is not focused).
    fn notify(&mut self, text: String) {
        if !self.board.settings.desktop_alerts {
            return;
        }
        if !self.desktop.contains(&text) {
            self.desktop.push(text);
        }
        self.desktop_at.get_or_insert_with(Instant::now);
    }
    fn dir(&self) -> Result<PathBuf> {
        self.project.clone().ok_or_else(|| crate::anyhow_txt!("No hay ningún proyecto abierto", "No project is open"))
    }
    fn save(&self) {
        if let Some(p) = &self.project {
            if let Ok(json) = serde_json::to_string_pretty(&self.board) {
                let _ = fs::write(p.join(".colmena/board.json"), json);
            }
        }
    }
}

#[derive(Serialize, Clone)]
struct PtyMsg<'a> {
    id: &'a str,
    data: &'a str,
}

pub struct Engine {
    app: AppHandle,
    inner: Mutex<Inner>,
}

fn worktree(project: &Path, id: &str) -> PathBuf {
    project.join(".colmena/worktrees").join(id)
}
fn run_dir(project: &Path) -> PathBuf {
    project.join(".colmena/run")
}
/// Pending news for the orchestrator chat, read and emptied by its UserPromptSubmit hook.
fn chat_news(project: &Path) -> PathBuf {
    run_dir(project).join(format!("{CHAT}.novedades"))
}

fn memory_path(project: &Path) -> PathBuf {
    project.join(".colmena/memory.md")
}

fn norm(p: &str) -> &str {
    p.trim().trim_start_matches("./").trim_end_matches('/')
}
/// Paths that never make two tasks clash, so they must not hold tasks back: everything in
/// .colmena/ (memory.md is merged by Colmena, the whiteboard through colmena-pizarra) and docs/
/// (each task writes its own doc and screenshots; a rare clash is caught when landing).
/// Planners list them in nearly every task, which used to run whole objectives one by one.
fn never_locks(p: &str) -> bool {
    p == ".colmena" || p.starts_with(".colmena/") || p == "docs" || p.starts_with("docs/")
}

fn overlaps(a: &[String], b: &[String]) -> bool {
    a.iter().any(|x| {
        let x = norm(x);
        b.iter().any(|y| {
            let y = norm(y);
            !x.is_empty()
                && !y.is_empty()
                && !never_locks(x)
                && !never_locks(y)
                && (x == y || x.starts_with(&format!("{y}/")) || y.starts_with(&format!("{x}/")))
        })
    })
}

fn tail(s: &str, n: usize) -> String {
    let chars: Vec<char> = s.chars().collect();
    chars[chars.len().saturating_sub(n)..].iter().collect()
}

fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c == '\x1b' {
            if it.peek() == Some(&'[') {
                it.next();
                for d in it.by_ref() {
                    if ('@'..='~').contains(&d) {
                        break;
                    }
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

impl Engine {
    pub fn new(app: AppHandle) -> Arc<Engine> {
        let engine = Arc::new(Engine { app, inner: Mutex::new(Inner::default()) });
        let e = engine.clone();
        thread::spawn(move || loop {
            thread::sleep(Duration::from_millis(800));
            e.monitor();
        });
        engine
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn snapshot(&self) -> Snapshot {
        let i = self.lock();
        Snapshot {
            project: i.project.as_ref().map(|p| p.display().to_string()),
            branch: i.project.as_deref().and_then(git::current_branch),
            board: i.board.clone(),
            needs: i.needs.clone(),
            planning: i.planning,
            landing: i.landing.clone(),
            live: i.live.keys().cloned().collect(),
            log: i.log.clone(),
            chat_busy: i.chat_busy,
            play_cmd: i.project.as_deref().and_then(|p| play_command(p, &i.board.settings)),
            playing: i.play.is_some(),
            assets_running: i.assets_running,
        }
    }

    fn emit(&self) {
        let _ = self.app.emit("snapshot", self.snapshot());
    }

    // ---------------------------------------------------------------- project

    pub fn open_project(self: &Arc<Self>, path: &str) -> Result<Snapshot> {
        let dir = PathBuf::from(path);
        let top = git(&dir, &["rev-parse", "--show-toplevel"])
            .map_err(|_| crate::anyhow_txt!("Esa carpeta no es un repositorio git", "That folder is not a git repository"))?;
        let top = PathBuf::from(top);
        git(&top, &["rev-parse", "HEAD"])
            .map_err(|_| crate::anyhow_txt!("El repositorio no tiene ningún commit todavía", "The repository has no commits yet"))?;

        fs::create_dir_all(top.join(".colmena/worktrees"))?;
        fs::create_dir_all(run_dir(&top))?;
        let exclude = PathBuf::from(git(&top, &["rev-parse", "--git-path", "info/exclude"])?);
        let exclude = if exclude.is_absolute() { exclude } else { top.join(exclude) };
        // The shared dependency folders are symlinks in the worktrees: a "node_modules/"
        // rule would not match a symlink, so they get their own rules.
        let mut current = fs::read_to_string(&exclude).unwrap_or_default();
        let mut add = vec![".colmena/".to_string()];
        add.extend(SHARED_DIRS.iter().map(|d| format!("/{d}")));
        let missing: Vec<&String> = add.iter().filter(|r| !current.lines().any(|l| l.trim() == r.as_str())).collect();
        if !missing.is_empty() {
            if let Some(parent) = exclude.parent() {
                fs::create_dir_all(parent)?;
            }
            if !current.is_empty() && !current.ends_with('\n') {
                current.push('\n');
            }
            for r in missing {
                current.push_str(r);
                current.push('\n');
            }
            fs::write(&exclude, current)?;
        }
        let mem = memory_path(&top);
        if !mem.exists() {
            fs::write(
                &mem,
                crate::idioma::tr("# Memoria compartida\n\nConvenciones, decisiones y trampas que todos los agentes deben conocer.\n\n", "# Shared memory\n\nConventions, decisions and pitfalls every agent should know.\n\n"),
            )?;
        }

        let board_file = top.join(".colmena/board.json");
        let mut board: Board = match fs::read_to_string(&board_file) {
            Ok(s) => serde_json::from_str(&s)
                .with_context(|| crate::txt!("{} está dañado; no lo sobrescribo", "{} is damaged; I will not overwrite it", board_file.display()))?,
            Err(_) => Board::default(),
        };
        for t in &mut board.tasks {
            match t.status {
                Status::Running | Status::Waiting => {
                    t.status = Status::Pending;
                    t.note = crate::idioma::tr("Se reanudará donde lo dejó", "Will resume where it left off").into();
                }
                // Reviews by the user are gone: deliveries that were waiting for one go to landing.
                Status::Landing | Status::Review => {
                    t.status = Status::Delivered;
                    t.review_reason.clear();
                    t.note = crate::idioma::tr("En cola para integrar", "Queued to merge").into();
                }
                _ => {}
            }
        }

        {
            let mut i = self.lock();
            for (_, live) in i.live.iter_mut() {
                let _ = live.killer.kill();
            }
            let epoch = i.epoch;
            *i = Inner { epoch, ..Inner::default() };
            i.project = Some(top.clone());
            i.board = board;
            i.log(format!("Proyecto abierto: {}", top.display()));
            i.save();
        }
        if let Some(cfg) = last_project_file(&self.app) {
            let _ = fs::write(cfg, top.display().to_string());
        }
        if let Err(err) = self.chat_start(false) {
            self.lock().log(crate::txt!("Orquestador: no se pudo abrir el chat: {err:#}", "Orchestrator: could not open the chat: {err:#}"));
        }
        self.emit();
        Ok(self.snapshot())
    }

    // ------------------------------------------------------------------ tasks

    /// Queues a Claude task that plays the game with a bot, measures the economy and leaves a report
    /// (and proposals) on the whiteboard, without touching the game's numbers.
    pub fn balance_test(&self) -> Result<String> {
        let project = self.lock().dir()?;
        let godot = project.join("project.godot").exists();
        self.add_task(
            crate::idioma::tr("Prueba de balance con un bot", "Balance test with a bot").into(),
            balance_prompt(godot, &chrono::Local::now().format("%d/%m %H:%M").to_string()),
            vec!["tests/bot/".into()],
            vec![],
            Some("claude".into()),
        )
    }

    pub fn add_task(
        &self,
        title: String,
        prompt: String,
        files: Vec<String>,
        deps: Vec<String>,
        agent: Option<String>,
    ) -> Result<String> {
        let mut i = self.lock();
        i.dir()?;
        i.board.next_id += 1;
        let id = format!("t{}", i.board.next_id);
        let agent = agent.unwrap_or_else(|| i.board.settings.default_agent.clone());
        let in_night = i.board.night.is_some();
        i.board.tasks.push(Task {
            id: id.clone(),
            title: title.clone(),
            prompt,
            files,
            deps,
            agent,
            status: Status::Pending,
            attempts: 0,
            base: None,
            note: String::new(),
            created_at: now(),
            delivered_at: 0,
            usage: Default::default(),
            active_ms: 0,
            review_reason: String::new(),
            night: in_night,
            difficulty: String::new(),
            handoff: false,
            final_review: false,
        });
        if let Some(n) = i.board.night.as_mut() {
            n.tasks.push(id.clone());
        }
        i.log(format!("Tarea nueva: {title}"));
        i.save();
        drop(i);
        self.emit();
        Ok(id)
    }

    pub fn update_settings(&self, settings: Settings) {
        let mut i = self.lock();
        i.board.settings = settings;
        i.save();
        drop(i);
        self.emit();
    }

    pub fn dismiss_need(&self, id: &str) {
        self.lock().needs.retain(|n| n.id != id);
        self.emit();
    }

    pub fn cancel_task(&self, id: &str) {
        let mut i = self.lock();
        if let Some(live) = i.live.remove(id) {
            let mut k = live.killer;
            let _ = k.kill();
        }
        i.set_status(id, Status::Cancelled, crate::idioma::tr("Cancelada por ti", "Cancelled by you"));
        i.usage_queue.push(id.to_string());
        i.clear_needs(id);
        let t = i.title(id);
        i.log(format!("Cancelada: {t}"));
        i.save();
        drop(i);
        self.emit();
    }

    /// Changes the agent of a task that is not working right now.
    pub fn set_task_agent(&self, id: &str, agent: String) -> Result<()> {
        let mut i = self.lock();
        let t = i.task_mut(id).ok_or_else(|| anyhow!("tarea desconocida"))?;
        if !matches!(t.status, Status::Pending | Status::Failed | Status::Cancelled) {
            crate::bail_txt!("Solo se puede cambiar el agente de una tarea pendiente, fallida o cancelada", "You can only change the agent of a pending, failed or cancelled task");
        }
        if t.agent == agent {
            return Ok(());
        }
        let old = std::mem::replace(&mut t.agent, agent.clone());
        // Another agent already worked on it: the new one starts its own conversation.
        if t.base.is_some() {
            t.handoff = true;
        }
        let title = t.title.clone();
        i.log(format!("{title}: agente {old} → {agent}"));
        i.save();
        drop(i);
        self.emit();
        Ok(())
    }

    pub fn retry_task(&self, id: &str) {
        let mut i = self.lock();
        if let Some(t) = i.task_mut(id) {
            if matches!(t.status, Status::Failed | Status::Cancelled) {
                t.status = Status::Pending;
                t.attempts = 0;
                t.note.clear();
            }
        }
        i.clear_needs(id);
        i.save();
        drop(i);
        self.emit();
    }

    pub fn remove_task(&self, id: &str) {
        self.cancel_task(id);
        let mut i = self.lock();
        let project = i.project.clone();
        let branch = i.task(id).map(|t| t.branch());
        i.board.tasks.retain(|t| t.id != id);
        for t in &mut i.board.tasks {
            t.deps.retain(|d| d != id);
        }
        i.scroll.remove(id);
        i.save();
        drop(i);
        if let (Some(p), Some(b)) = (project, branch) {
            let wt = worktree(&p, id);
            let _ = git(&p, &["worktree", "remove", "--force", &wt.display().to_string()]);
            let _ = git(&p, &["branch", "-D", &b]);
        }
        self.emit();
    }

    /// Delivers whatever the agent has, without waiting for it to commit.
    pub fn force_deliver(self: &Arc<Self>, id: &str) {
        let e = self.clone();
        let id = id.to_string();
        thread::spawn(move || {
            if let Err(err) = e.deliver(&id) {
                e.fail(&id, &crate::txt!("No se pudo entregar: {err:#}", "Could not deliver: {err:#}"));
            }
        });
    }

    pub fn read_memory(&self) -> Result<String> {
        let p = self.lock().dir()?;
        Ok(fs::read_to_string(memory_path(&p)).unwrap_or_default())
    }
    pub fn write_memory(&self, text: &str) -> Result<()> {
        let p = self.lock().dir()?;
        fs::write(memory_path(&p), text)?;
        Ok(())
    }

    fn fail(&self, id: &str, why: &str) {
        let mut i = self.lock();
        if let Some(live) = i.live.remove(id) {
            let mut k = live.killer;
            let _ = k.kill();
        }
        i.set_status(id, Status::Failed, why);
        i.usage_queue.push(id.to_string());
        let t = i.title(id);
        i.need(Some(id), "failed", crate::txt!("«{t}» ha fallado: {why}", "“{t}” failed: {why}"));
        i.log(format!("Fallida: {t}: {why}"));
        i.chat_note(crate::txt!("FALLÓ la tarea {id} «{t}»: {why}. Log: .colmena/run/{id}.log", "Task {id} “{t}” FAILED: {why}. Log: .colmena/run/{id}.log"), true);
        if i.landing.as_deref() == Some(id) {
            i.landing = None;
        }
        i.save();
        drop(i);
        self.emit();
    }

    // --------------------------------------------------------------- planning

    pub fn plan(self: &Arc<Self>, objective: String, agent: Option<String>) -> Result<()> {
        let (project, agent, model, max) = {
            let mut i = self.lock();
            let p = i.dir()?;
            if i.planning {
                crate::bail_txt!("El orquestador ya está planificando", "The orchestrator is already planning");
            }
            i.planning = true;
            i.log(crate::txt!("Orquestador: planificando «{objective}»", "Orchestrator: planning “{objective}”"));
            let agent = agent.unwrap_or_else(|| i.board.settings.default_agent.clone());
            (p, agent, i.board.settings.clone(), i.board.settings.max_agents.max(2) * 2)
        };
        self.emit();
        let e = self.clone();
        thread::spawn(move || {
            let result = run_planner(&project, &objective, &agent, &model, max);
            match result {
                Ok(tasks) => {
                    // Agents that can run now: a task routed to one that cannot goes to the planner's.
                    let ready: Vec<&str> = if model.auto_assign {
                        crate::agents::status().into_iter().filter(|a| a.ready).map(|a| a.id).collect()
                    } else {
                        vec![]
                    };
                    let mut map: HashMap<String, String> = HashMap::new();
                    let mut ids = vec![];
                    let mut unavailable = vec![];
                    // Open tasks per agent: with several agents for a difficulty, each new task goes to the
                    // one with the least work, so they share it.
                    let (mut load, out): (HashMap<String, usize>, Vec<String>) = {
                        let i = e.lock();
                        let mut load = HashMap::new();
                        for t in i.board.tasks.iter().filter(|t| matches!(t.status, Status::Pending | Status::Running | Status::Waiting)) {
                            *load.entry(t.agent.clone()).or_insert(0) += 1;
                        }
                        let out = i.board.agent_out.iter().filter(|(_, until)| **until > now()).map(|(a, _)| a.clone()).collect();
                        (load, out)
                    };
                    for t in &tasks {
                        let difficulty = normalize_difficulty(&t.difficulty);
                        let wanted = model.agents_for(difficulty);
                        let usable: Vec<&String> =
                            wanted.iter().filter(|a| ready.contains(&a.as_str()) && !out.contains(a)).collect();
                        for a in wanted.iter().filter(|a| !ready.contains(&a.as_str())) {
                            if !unavailable.contains(a) {
                                unavailable.push(a.clone());
                            }
                        }
                        let chosen = pick_least_loaded(&usable, &load).unwrap_or_else(|| agent.clone());
                        *load.entry(chosen.clone()).or_insert(0) += 1;
                        let id = e
                            .add_task(t.title.clone(), t.prompt.clone(), t.files.clone(), vec![], Some(chosen))
                            .unwrap_or_default();
                        map.insert(t.id.clone(), id.clone());
                        ids.push((id, difficulty));
                    }
                    let mut i = e.lock();
                    for (t, (id, difficulty)) in tasks.iter().zip(ids) {
                        let deps: Vec<String> = t.deps.iter().filter_map(|d| map.get(d).cloned()).collect();
                        if let Some(task) = i.task_mut(&id) {
                            task.deps = deps;
                            task.difficulty = difficulty.to_string();
                        }
                    }
                    if model.final_review && tasks.len() >= 2 {
                        let all: Vec<String> = map.values().cloned().collect();
                        let titles: Vec<String> = tasks.iter().map(|t| format!("- {}", t.title)).collect();
                        let prompt = final_review_prompt(&objective, &titles.join("\n"), &model.check_cmd);
                        drop(i);
                        let id = e
                            .add_task(crate::txt!("Revisión final: {}", "Final review: {}", short(&objective, 60)), prompt, vec![], all, Some("claude".into()))
                            .unwrap_or_default();
                        i = e.lock();
                        if let Some(t) = i.task_mut(&id) {
                            t.final_review = true;
                        }
                    }
                    i.planning = false;
                    if let Some(f) = i.planning_file.take() {
                        let _ = fs::remove_file(f);
                    }
                    if !unavailable.is_empty() {
                        i.log(crate::txt!(
                            "Orquestador: {} no está disponible; sus tareas van a {agent}", "Orchestrator: {} is not available; its tasks go to {agent}",
                            unavailable.join(", ")
                        ));
                    }
                    i.log(crate::txt!("Orquestador: {} tareas en el tablero", "Orchestrator: {} tasks on the board", tasks.len()));
                    i.chat_note(crate::txt!("El planificador repartió «{}» en {} tareas", "The planner split “{}” into {} tasks", short(&objective, 100), tasks.len()), false);
                    i.save();
                }
                Err(err) => {
                    let mut i = e.lock();
                    i.planning = false;
                    if let Some(f) = i.planning_file.take() {
                        let _ = fs::remove_file(f);
                    }
                    i.need(None, "plan", crate::txt!("El orquestador no pudo planificar: {err:#}", "The orchestrator could not plan: {err:#}"));
                    i.log(format!("Orquestador: error: {err:#}"));
                    i.chat_note(crate::txt!("El planificador NO pudo repartir «{}»: {err:#}", "The planner could NOT split “{}”: {err:#}", short(&objective, 100)), true);
                }
            }
            e.emit();
        });
        Ok(())
    }

    // -------------------------------------------------------------- terminals

    pub fn pty_write(&self, id: &str, data: &str) {
        let mut i = self.lock();
        if id == CHAT {
            i.chat_input_at = Some(Instant::now());
        }
        let mut woke = false;
        if let Some(live) = i.live.get_mut(id) {
            let _ = live.writer.write_all(data.as_bytes());
            let _ = live.writer.flush();
            live.last_output = Instant::now();
            live.idle_flagged = false;
            live.stall_checked = false;
            woke = true;
        }
        if woke && i.task(id).map(|t| t.status) == Some(Status::Waiting) {
            i.set_status(id, Status::Running, "");
            i.clear_needs(id);
            drop(i);
            self.emit();
        }
    }

    pub fn pty_resize(&self, id: &str, cols: u16, rows: u16) {
        let i = self.lock();
        if let Some(live) = i.live.get(id) {
            let _ = live.master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 });
        }
    }

    pub fn pty_snapshot(&self, id: &str) -> String {
        self.lock().scroll.get(id).cloned().unwrap_or_default()
    }

    fn spawn_pty(
        self: &Arc<Self>,
        id: &str,
        prog: &str,
        args: &[String],
        env: &[(String, String)],
        cwd: &Path,
        log_path: Option<PathBuf>,
    ) -> Result<()> {
        let pair = native_pty_system().openpty(PtySize { rows: 30, cols: 110, pixel_width: 0, pixel_height: 0 })?;
        let mut cmd = CommandBuilder::new(prog);
        cmd.args(args);
        cmd.cwd(cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("COLMENA_TASK", id);
        cmd.env("PWD", cwd);
        for (k, v) in env {
            cmd.env(k, v);
        }
        let mut child = pair
            .slave
            .spawn_command(cmd)
            .with_context(|| crate::txt!("no se pudo lanzar «{prog}» (¿está instalado?)", "could not start “{prog}” (is it installed?)"))?;
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader()?;
        let writer = pair.master.take_writer()?;
        let killer = child.clone_killer();

        let epoch = {
            let mut i = self.lock();
            i.epoch += 1;
            let epoch = i.epoch;
            if let Some(old) = i.live.remove(id) {
                let mut k = old.killer;
                let _ = k.kill();
            }
            let events_offset = fs::metadata(self_events(&i, id)).map(|m| m.len()).unwrap_or(0);
            i.live.insert(
                id.to_string(),
                Live {
                    epoch,
                    killer,
                    writer,
                    master: pair.master,
                    last_output: Instant::now(),
                    idle_flagged: false,
                    stall_checked: false,
                    since: now(),
                    events_offset,
                },
            );
            epoch
        };

        let e = self.clone();
        let rid = id.to_string();
        thread::spawn(move || {
            let mut log = log_path.and_then(|p| {
                fs::OpenOptions::new().create(true).append(true).open(p).ok()
            });
            let mut buf = [0u8; 16384];
            let mut carry: Vec<u8> = vec![];
            loop {
                let n = match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => n,
                };
                if let Some(f) = log.as_mut() {
                    let _ = f.write_all(&buf[..n]);
                }
                carry.extend_from_slice(&buf[..n]);
                let valid = match std::str::from_utf8(&carry) {
                    Ok(_) => carry.len(),
                    Err(err) if err.error_len().is_none() => err.valid_up_to(),
                    Err(_) => carry.len(),
                };
                let text = String::from_utf8_lossy(&carry[..valid]).into_owned();
                carry.drain(..valid);
                if text.is_empty() {
                    continue;
                }
                let mut flagged = false;
                {
                    let mut i = e.lock();
                    if let Some(l) = i.live.get_mut(&rid) {
                        if l.epoch == epoch {
                            l.last_output = Instant::now();
                        }
                    }
                    if text.contains("No providers are available")
                        || text.contains("ProviderModelNotFound")
                        || text.contains("Add credits to continue")
                    {
                        let t = i.title(&rid);
                        flagged |= i.need(
                            Some(&rid),
                            "provider",
                            crate::txt!("«{t}»: el agente no tiene modelo disponible. Si es Kilo, inicia sesión una vez con «kilo account login»; si es local, revisa el modelo de Ollama en Ajustes.", "“{t}”: the agent has no model available. For Kilo, sign in once with “kilo account login”; for the local agent, check the Ollama model in Settings."),
                        );
                    }
                    if text.contains("trust this folder") {
                        let t = i.title(&rid);
                        i.set_status(&rid, Status::Waiting, crate::idioma::tr("Pide permiso para trabajar en la carpeta", "Asks for permission to work in the folder"));
                        flagged |= i.need(
                            Some(&rid),
                            "trust",
                            crate::txt!("Claude pregunta si confías en este repositorio («{t}»). Respóndele en su terminal: una vez aceptado, vale para todas las tareas.", "Claude asks whether you trust this repository (“{t}”). Answer in its terminal: once accepted, it applies to every task."),
                        );
                    }
                    let s = i.scroll.entry(rid.clone()).or_default();
                    s.push_str(&text);
                    if s.len() > SCROLL_CAP {
                        let mut cut = s.len() - SCROLL_CAP;
                        while !s.is_char_boundary(cut) {
                            cut += 1;
                        }
                        s.drain(..cut);
                    }
                }
                let _ = e.app.emit("pty", PtyMsg { id: &rid, data: &text });
                if flagged {
                    e.emit();
                }
            }
        });

        let e = self.clone();
        let wid = id.to_string();
        thread::spawn(move || {
            let ok = child.wait().map(|s| s.success()).unwrap_or(false);
            e.on_exit(&wid, epoch, ok);
        });
        Ok(())
    }

    fn on_exit(self: &Arc<Self>, id: &str, epoch: u64, ok: bool) {
        let mut i = self.lock();
        match i.live.get(id) {
            Some(l) if l.epoch == epoch => {
                i.live.remove(id);
            }
            _ => return,
        }
        if id == CHAT {
            i.chat_busy = false;
            // A resumed session that dies at once is gone (deleted, other machine): start anew.
            let gone = matches!(i.chat_started, Some((at, true)) if at.elapsed() < Duration::from_secs(8));
            i.chat_started = None;
            let msg = crate::idioma::tr("\r\n\x1b[2m[Colmena] el orquestador se cerró. Pulsa «Abrir» para volver a hablar con él.\x1b[0m\r\n", "\r\n\x1b[2m[Colmena] the orchestrator closed. Click “Open” to talk to it again.\x1b[0m\r\n");
            if !gone {
                i.scroll.entry(id.to_string()).or_default().push_str(msg);
            }
            drop(i);
            if gone {
                self.lock().log(crate::idioma::tr("Orquestador: la conversación anterior no se pudo recuperar; empiezo una nueva", "Orchestrator: the previous conversation could not be recovered; starting a new one"));
                if let Err(err) = self.chat_start(true) {
                    self.lock().log(format!("Orquestador: {err:#}"));
                }
            } else {
                let _ = self.app.emit("pty", PtyMsg { id, data: msg });
            }
            self.emit();
            return;
        }
        let msg = crate::txt!("\r\n\x1b[2m[Colmena] el agente terminó ({})\x1b[0m\r\n", "\r\n\x1b[2m[Colmena] the agent finished ({})\x1b[0m\r\n", if ok { "ok" } else { crate::idioma::tr("con error", "with an error") });
        i.scroll.entry(id.to_string()).or_default().push_str(&msg);
        let status = i.task(id).map(|t| t.status);
        drop(i);
        let _ = self.app.emit("pty", PtyMsg { id, data: &msg });
        if matches!(status, Some(Status::Running | Status::Waiting)) {
            self.evaluate(id, true);
        }
        self.emit();
    }

    // ---------------------------------------------------------------- workers

    fn worker_prompt(t: &Task) -> String {
        let files = if t.files.is_empty() { "(no especificados)".to_string() } else { t.files.join(", ") };
        format!(
            "Eres un agente de un equipo coordinado por Colmena. Trabajas en tu propia copia del repositorio \
(un git worktree) en la rama {branch}; otros agentes trabajan a la vez en otras ramas.\n\n\
TAREA: {title}\n\n{prompt}\n\n\
Archivos que te pertenecen: {files}. Evita tocar otros archivos salvo que sea imprescindible.\n\n\
Memoria compartida del equipo: .colmena/memory.md (en tu carpeta, git la ignora). Léela antes de empezar y añade al final lo que aprendas que sirva a \
otros agentes (convenciones, decisiones, trampas).\n\n\
{assets}\
Reglas:\n\
- No hagas push, ni abras pull requests, ni crees tags, ni despliegues. Colmena integra tu trabajo en local.\n\
- Si necesitas una decisión del usuario, pregunta y espera su respuesta.\n\
- Cuando termines del todo, haz commit de todo tu trabajo en esta rama (git add -A && git commit). Ese commit es tu entrega.",
            branch = t.branch(),
            title = t.title,
            prompt = t.prompt,
            assets = format!("{}{}", crate::assets::prompt_hint(), crate::idioma::prompt_hint()),
        )
    }

    /// Starts (or resumes) the agent of a task. `message` replaces the task prompt.
    fn spawn_worker(self: &Arc<Self>, id: &str, message: Option<String>) -> Result<()> {
        let (project, task, settings) = {
            let mut i = self.lock();
            // An agent out of quota hangs: its tasks go to Claude until it is back.
            i.board.agent_out.retain(|_, until| *until > now());
            let out = i.task(id).map(|t| t.agent.clone()).filter(|a| i.board.agent_out.contains_key(a));
            if let Some(agent) = out {
                if let Some(t) = i.task_mut(id) {
                    t.agent = FALLBACK_AGENT.into();
                    t.handoff = t.base.is_some();
                }
                let title = i.title(id);
                i.log(crate::txt!("{title}: {agent} sigue sin uso disponible; la hace {FALLBACK_AGENT}", "{title}: {agent} still has no usage left; {FALLBACK_AGENT} takes it"));
            }
            let t = i.task(id).cloned().ok_or_else(|| anyhow!("tarea desconocida"))?;
            (i.dir()?, t, i.board.settings.clone())
        };
        if task.agent == "local" {
            crate::agents::ensure_ollama()?;
            // ComfyUI and a local model do not fit in the GPU together.
            crate::assets::free_comfy();
        }
        let wt = worktree(&project, id);
        let resume = wt.exists() && task.base.is_some();
        if !resume {
            let base = git(&project, &["rev-parse", "HEAD"])?;
            let _ = git(&project, &["worktree", "prune"]);
            git(&project, &["worktree", "add", "-f", "-B", &task.branch(), &wt.display().to_string(), &base])?;
            fs::create_dir_all(wt.join(".colmena"))?;
            let _ = fs::copy(memory_path(&project), wt.join(".colmena/memory.md"));
            let mut i = self.lock();
            if let Some(t) = i.task_mut(id) {
                t.base = Some(base);
            }
        }
        link_shared_dirs(&project, &wt);
        // After a change of agent, the new one gets the whole task, not a "continue".
        // Headless agents never continue either: their runs are one-shot, and resuming one
        // that ended badly (Kilo after a rejected permission) hangs without a word.
        let handoff = resume && (task.handoff || task.agent != "claude");
        let resume = resume && !handoff;
        let text = match message {
            _ if handoff => {
                let who = if task.handoff { "Otro agente empezó" } else { "Una ejecución anterior empezó" };
                let mut t = format!(
                    "{}\n\n{who} esta tarea antes que tú. Mira lo que ya hay en la rama \
(git log {base}..HEAD y git status) y continúa a partir de ahí.",
                    Self::worker_prompt(&task),
                    base = task.base.as_deref().unwrap_or("HEAD"),
                );
                if let Some(m) = message {
                    t.push_str(&format!("\n\nAdemás: {m}"));
                }
                t
            }
            Some(m) => m,
            None if resume => format!(
                "Continúa con tu tarea «{}» donde la dejaste. Cuando termines del todo, haz commit de todo en esta rama.",
                task.title
            ),
            None => Self::worker_prompt(&task),
        };

        let (prog, args, env) = match crate::agents::run_cmd(&task.agent, &settings, resume) {
            Some(mut cmd) => {
                cmd.args.push(text);
                (cmd.prog, cmd.args, cmd.env)
            }
            None => {
                let events = run_dir(&project).join(format!("{id}.events"));
                let hook = |kind: &str| {
                    serde_json::json!([{ "hooks": [{ "type": "command",
                        "command": format!("printf '{kind}\\n' >> '{}'", events.display()) }] }])
                };
                let hooks = serde_json::json!({ "hooks": { "Stop": hook("stop"), "Notification": hook("notify") } });
                let settings_file = run_dir(&project).join(format!("{id}.settings.json"));
                fs::write(&settings_file, hooks.to_string())?;
                let mut a = vec![
                    "--permission-mode".to_string(),
                    // Always automatic: Claude decides on its own which actions are safe.
                    "auto".to_string(),
                    "--settings".into(),
                    settings_file.display().to_string(),
                ];
                if resume {
                    a.push("--continue".into());
                }
                a.push(text);
                ("claude", a, vec![])
            }
        };

        self.spawn_pty(id, prog, &args, &env, &wt, Some(run_dir(&project).join(format!("{id}.log"))))?;
        let mut i = self.lock();
        i.set_status(id, Status::Running, "");
        if let Some(t) = i.task_mut(id) {
            t.handoff = false;
        }
        let verb = if resume { "Reanudada" } else { "Arranca" };
        let t = i.title(id);
        i.log(format!("{verb}: {t} ({})", task.agent));
        i.save();
        drop(i);
        self.emit();
        Ok(())
    }

    /// Decides what a stopped agent left: a delivery, a question, or nothing.
    fn evaluate(self: &Arc<Self>, id: &str, finished: bool) {
        let (project, task) = {
            let i = self.lock();
            match (i.project.clone(), i.task(id).cloned()) {
                (Some(p), Some(t)) => (p, t),
                _ => return,
            }
        };
        if !task.status.active() {
            return;
        }
        let wt = worktree(&project, id);
        let base = task.base.clone().unwrap_or_default();
        let commits = git::commits_since(&wt, &base);
        let dirty = git::is_dirty(&wt, true).unwrap_or(false);

        if commits > 0 || (finished && dirty) {
            if let Err(err) = self.deliver(id) {
                self.fail(id, &crate::txt!("No se pudo entregar: {err:#}", "Could not deliver: {err:#}"));
            }
            return;
        }
        let mut i = self.lock();
        let t = task.title.clone();
        // A review that found nothing to fix is a good outcome, not a failure.
        if task.final_review && !dirty {
            if let Some(live) = i.live.remove(id) {
                let mut k = live.killer;
                let _ = k.kill();
            }
            i.set_status(id, Status::Landed, crate::idioma::tr("Sin errores que corregir", "No bugs to fix"));
            i.chat_note(crate::txt!("OBJETIVO TERMINADO: «{t}» no encontró errores que corregir", "GOAL DONE: “{t}” found no bugs to fix"), true);
            if i.board.tasks.iter().all(|t| matches!(t.status, Status::Landed | Status::Cancelled)) {
                i.chat_note(crate::idioma::tr("Todas las tareas del tablero están terminadas", "Every task on the board is done"), true);
            }
            i.usage_queue.push(id.to_string());
            i.clear_needs(id);
            i.log(crate::txt!("{t}: sin errores que corregir", "{t}: no bugs to fix"));
            i.save();
            drop(i);
            let _ = git(&project, &["worktree", "remove", "--force", &wt.display().to_string()]);
            let _ = git(&project, &["branch", "-D", &task.branch()]);
            self.emit();
            // The objective is done like any other: install what the team landed.
            self.maybe_install(&project, false);
            return;
        }
        if finished {
            drop(i);
            // Some agents (Codex) exit when their account runs out instead of hanging.
            let log = run_dir(&project).join(format!("{id}.log"));
            if task.agent != FALLBACK_AGENT {
                if let Some(why) = crate::agents::quota_error(&task.agent, now().saturating_sub(1800), &log) {
                    self.agent_out_of_quota(&task.agent, &why);
                    return;
                }
            }
            self.fail(id, crate::idioma::tr("el agente terminó sin hacer cambios", "the agent finished without making changes"));
            return;
        }
        i.set_status(id, Status::Waiting, crate::idioma::tr("Espera tu respuesta", "Waiting for your answer"));
        if dirty {
            i.need(Some(id), "stopped", crate::txt!("«{t}» se detuvo con cambios sin commit. Respóndele en su terminal o pulsa Entregar.", "“{t}” stopped with uncommitted changes. Answer in its terminal or click Deliver."));
            i.chat_note(crate::txt!("La tarea {id} «{t}» se detuvo y espera al usuario en su terminal", "Task {id} “{t}” stopped and is waiting for the user in its terminal"), false);
        } else {
            i.need(Some(id), "stopped", crate::txt!("«{t}» se detuvo y espera tu respuesta.", "“{t}” stopped and is waiting for your answer."));
            i.chat_note(crate::txt!("La tarea {id} «{t}» se detuvo y espera al usuario en su terminal", "Task {id} “{t}” stopped and is waiting for the user in its terminal"), false);
        }
        i.save();
        drop(i);
        self.emit();
    }

    fn deliver(self: &Arc<Self>, id: &str) -> Result<()> {
        let (project, title) = {
            let i = self.lock();
            (i.dir()?, i.title(id))
        };
        let wt = worktree(&project, id);
        merge_memory(&project, &wt);
        git::commit_all(&wt, &format!("colmena: {title}"))?;
        // No delivery waits for the user: Claude's final review checks the whole objective.
        let review: Option<String> = None;
        let mut i = self.lock();
        if let Some(t) = i.task_mut(id) {
            t.delivered_at = now();
            match &review {
                Some(why) => {
                    t.status = Status::Review;
                    t.review_reason = why.clone();
                    t.note = crate::idioma::tr("Espera tu revisión", "Waiting for your review").into();
                }
                None => {
                    t.status = Status::Delivered;
                    t.review_reason.clear();
                    t.note = crate::idioma::tr("En cola para integrar", "Queued to merge").into();
                }
            }
        }
        i.clear_needs(id);
        i.usage_queue.push(id.to_string());
        match review {
            Some(why) => {
                i.need(Some(id), "review", crate::txt!("«{title}» está entregada pero {why}. Revísala antes de integrarla.", "“{title}” is delivered but {why}. Review it before merging."));
                i.log(format!("Por revisar: {title} ({why})"));
            }
            None => i.log(format!("Entregada: {title}")),
        }
        i.save();
        drop(i);
        self.emit();
        Ok(())
    }

    // ------------------------------------------------------- orchestrator chat

    /// Opens the orchestrator chat: Claude Code in the main checkout, resuming its session.
    /// `fresh` ends the current conversation and starts a new one.
    pub fn chat_start(self: &Arc<Self>, fresh: bool) -> Result<()> {
        let (project, session, resume) = {
            let mut i = self.lock();
            let project = i.dir()?;
            if i.live.contains_key(CHAT) && !fresh {
                return Ok(());
            }
            if fresh || i.board.chat_session.is_empty() {
                i.board.chat_session = uuid::Uuid::new_v4().to_string();
                i.scroll.remove(CHAT);
                i.save();
                (project, i.board.chat_session.clone(), false)
            } else {
                (project, i.board.chat_session.clone(), true)
            }
        };
        let run = run_dir(&project);
        let events = run.join(format!("{CHAT}.events"));
        let hook = |kind: &str| {
            serde_json::json!([{ "hooks": [{ "type": "command",
                "command": format!("printf '{kind}\\n' >> '{}'", events.display()) }] }])
        };
        // Before each message the chat gets what happened in the team since the last one.
        let news = chat_news(&project);
        let read_news = news_hook(&events, &news);
        let hooks = serde_json::json!({ "hooks": {
            "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": read_news }] }],
            "Stop": hook("stop"), "Notification": hook("notify") } });
        let settings_file = run.join(format!("{CHAT}.settings.json"));
        fs::write(&settings_file, hooks.to_string())?;
        let mut args = vec![
            "--permission-mode".to_string(),
            "auto".into(),
            "--settings".into(),
            settings_file.display().to_string(),
            "--append-system-prompt".into(),
            format!("{}\n\n{}\n\n{}", chat_prompt(), crate::assets::prompt_hint().trim(), crate::idioma::prompt_hint().trim()),
        ];
        if resume {
            args.push("--resume".into());
        } else {
            args.push("--session-id".into());
        }
        args.push(session);
        {
            let mut i = self.lock();
            i.chat_busy = false;
            i.chat_ready = false;
        }
        self.spawn_pty(CHAT, "claude", &args, &[], &project, Some(run.join(format!("{CHAT}.log"))))?;
        let mut i = self.lock();
        i.chat_started = Some((Instant::now(), resume));
        i.log(if resume { crate::idioma::tr("Orquestador: conversación recuperada", "Orchestrator: conversation resumed") } else { crate::idioma::tr("Orquestador: conversación nueva", "Orchestrator: new conversation") });
        drop(i);
        self.emit();
        Ok(())
    }

    /// Work the chat hands to the team: JSON files in .colmena/inbox/. Returns true if any was taken.
    /// Boards that agents prepared with `colmena-pizarra montar`: into the whiteboard, and to the open tab.
    fn read_pizarra_inbox(self: &Arc<Self>) -> bool {
        let Some(project) = self.lock().project.clone() else { return false };
        let Ok(entries) = fs::read_dir(project.join(".colmena/pizarra-entrada")) else { return false };
        let mut files: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "json")).collect();
        files.sort();
        let mut any = false;
        for f in files {
            let Ok(text) = fs::read_to_string(&f) else { continue };
            let op: serde_json::Value = match serde_json::from_str(&text) {
                Ok(v) => v,
                Err(_) => {
                    let _ = fs::rename(&f, f.with_extension("json.mal"));
                    continue;
                }
            };
            match crate::assets::pizarra_apply(&project, &op) {
                Ok(()) => {
                    let _ = fs::remove_file(&f);
                    let _ = self.app.emit("pizarra-op", &op);
                    let names: Vec<String> = op["boards"]
                        .as_object()
                        .into_iter()
                        .flatten()
                        .filter_map(|(_, b)| b.get("name").and_then(|n| n.as_str()).map(String::from))
                        .collect();
                    let what = if names.is_empty() { crate::idioma::tr("tarjetas nuevas", "new cards").to_string() } else { crate::txt!("el tablero «{}»", "the board “{}”", names.join("», «")) };
                    let mut i = self.lock();
                    i.log(crate::txt!("Pizarra: Claude ha montado {what}", "Whiteboard: Claude has made {what}"));
                    any = true;
                }
                Err(err) => {
                    self.lock().log(crate::txt!("Pizarra: no se pudo añadir {}: {err}", "Whiteboard: could not add {}: {err}", f.display()));
                    let _ = fs::rename(&f, f.with_extension("json.mal"));
                }
            }
        }
        any
    }

    fn read_inbox(self: &Arc<Self>) -> bool {
        let Some(project) = self.lock().project.clone() else { return false };
        let dir = project.join(".colmena/inbox");
        let pending = dir.join(PLANNING_DIR);
        // An objective left here with no planner running: Colmena stopped mid-plan. Retry it.
        if !self.lock().planning {
            for e in fs::read_dir(&pending).into_iter().flatten().flatten() {
                let _ = fs::rename(e.path(), dir.join(e.file_name()));
            }
        }
        let Ok(entries) = fs::read_dir(&dir) else { return false };
        let mut files: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "json"))
            .collect();
        files.sort();
        let mut taken = false;
        for f in files {
            let Ok(text) = fs::read_to_string(&f) else { continue };
            let v: serde_json::Value = match serde_json::from_str(&text) {
                Ok(v) => v,
                // Maybe still being written: try again on the next tick, and give up after a minute.
                Err(_) => {
                    let old = fs::metadata(&f)
                        .and_then(|m| m.modified())
                        .map(|t| t.elapsed().unwrap_or_default() > Duration::from_secs(60))
                        .unwrap_or(true);
                    if old {
                        let _ = fs::rename(&f, f.with_extension("json.mal"));
                        self.lock().log(crate::txt!("Orquestador: {} no es JSON válido; lo ignoro", "Orchestrator: {} is not valid JSON; ignoring it", f.display()));
                        taken = true;
                    }
                    continue;
                }
            };
            let str_of = |v: &serde_json::Value, k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
            let list_of = |v: &serde_json::Value, k: &str| -> Vec<String> {
                v.get(k)
                    .and_then(|x| x.as_array())
                    .map(|a| a.iter().filter_map(|s| s.as_str().map(String::from)).collect())
                    .unwrap_or_default()
            };
            let agent = Some(str_of(&v, "agente")).filter(|a| !a.is_empty());
            let result = if let Some(obj) = Some(str_of(&v, "objetivo")).filter(|o| !o.is_empty()) {
                if self.lock().planning {
                    continue; // the planner is busy: keep it for later
                }
                // Keep the file until the plan is on the board.
                let keep = pending.join(f.file_name().unwrap_or_default());
                if fs::create_dir_all(&pending).is_ok() && fs::rename(&f, &keep).is_ok() {
                    self.lock().planning_file = Some(keep.clone());
                }
                let r = self.plan(obj.clone(), agent);
                if r.is_err() {
                    self.lock().planning_file = None;
                    let _ = fs::remove_file(&keep);
                }
                r.map(|_| crate::txt!("objetivo enviado al planificador: «{}»", "goal sent to the planner: “{}”", short(&obj, 80)))
            } else if let Some(t) = v.get("tarea") {
                let title = str_of(t, "titulo");
                let prompt = str_of(t, "instrucciones");
                let agent = Some(str_of(t, "agente")).filter(|a| !a.is_empty()).or(agent);
                if title.is_empty() {
                    Err(crate::anyhow_txt!("la tarea no tiene título", "the task has no title"))
                } else {
                    let prompt = if prompt.is_empty() { title.clone() } else { prompt };
                    self.add_task(title.clone(), prompt, list_of(t, "archivos"), vec![], agent)
                        .map(|_| crate::txt!("tarea añadida al tablero: «{title}»", "task added to the board: “{title}”"))
                }
            } else {
                Err(crate::anyhow_txt!("no tiene «objetivo» ni «tarea»", "it has neither “objetivo” nor “tarea”"))
            };
            let _ = fs::remove_file(&f);
            let mut i = self.lock();
            match result {
                Ok(what) => i.log(crate::txt!("Orquestador: {what}", "Orchestrator: {what}")),
                Err(err) => {
                    i.need(None, "inbox", crate::txt!("El orquestador mandó trabajo que no pude usar: {err:#}", "The orchestrator sent work I could not use: {err:#}"));
                }
            }
            taken = true;
        }
        taken
    }

    /// Asks the orchestrator chat to report important news, once it is free and the user is not typing.
    fn chat_alert(self: &Arc<Self>) {
        let mut i = self.lock();
        let Some(at) = i.chat_alert_at else { return };
        if !i.board.settings.chat_alerts {
            i.chat_alert_at = None;
            return;
        }
        let quiet = |t: Option<Instant>, secs: u64| t.is_none_or(|t| t.elapsed() > Duration::from_secs(secs));
        // Typing into a dialog (trust this folder, a permission) could answer it for the user:
        // only once the chat has handled a message since it started.
        let ready = i.live.contains_key(CHAT)
            && i.chat_ready
            && !i.chat_busy
            && at.elapsed() > Duration::from_secs(8) // let related news gather into one message
            && quiet(i.chat_input_at, 30)
            && i.chat_started.is_some_and(|(t, _)| t.elapsed() > Duration::from_secs(15));
        if !ready {
            return;
        }
        i.chat_alert_at = None;
        drop(i);
        let e = self.clone();
        thread::spawn(move || {
            e.chat_type(crate::idioma::tr("Colmena: hay novedades importantes del equipo. Cuéntamelas en pocas líneas y, si hace falta, propón el siguiente paso (no empieces trabajo grande sin preguntarme).", "Colmena: there is important news from the team. Tell me in a few lines and, if needed, suggest the next step (do not start big work without asking me)."));
            thread::sleep(Duration::from_millis(400));
            e.chat_type("\r");
        });
        self.emit();
    }

    /// What Discord shows about Colmena; None when there is no project or the user turned it off.
    pub fn presence(&self) -> Option<crate::discord::Presence> {
        let i = self.lock();
        let s = &i.board.settings;
        let project = i.project.as_ref().filter(|_| s.discord)?;
        let name = project.file_name().map(|n| n.to_string_lossy().into_owned());
        let tasks = &i.board.tasks;
        let count = |st: Status| tasks.iter().filter(|t| t.status == st).count();
        Some(crate::discord::describe(
            name.as_deref().filter(|_| s.discord_project),
            count(Status::Running),
            count(Status::Landed),
            tasks.len() - count(Status::Cancelled),
            i.planning,
        ))
    }

    /// Shows the queued news as one desktop notification, a few seconds after the first one,
    /// unless the user is looking at Colmena already. Clicking it brings Colmena to the front.
    fn desktop_notify(self: &Arc<Self>) {
        let mut i = self.lock();
        if !i.desktop_at.is_some_and(|t| t.elapsed() > Duration::from_secs(4)) {
            return;
        }
        i.desktop_at = None;
        let news = std::mem::take(&mut i.desktop);
        let project = i.project.as_ref().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        drop(i);
        let window = self.app.get_webview_window("main");
        if news.is_empty() || window.as_ref().and_then(|w| w.is_focused().ok()).unwrap_or(false) {
            return;
        }
        let body = desktop_body(&news);
        thread::spawn(move || {
            let out = Command::new("notify-send")
                .args(["-a", "Colmena", "-i", "colmena", "-A", crate::idioma::tr("abrir=Abrir Colmena", "abrir=Open Colmena"), "--wait"])
                .arg(format!("Colmena · {project}"))
                .arg(body)
                .stdin(Stdio::null())
                .output();
            if out.is_ok_and(|o| String::from_utf8_lossy(&o.stdout).trim() == "abrir") {
                if let Some(w) = window {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
        });
    }

    fn chat_type(&self, text: &str) {
        let mut i = self.lock();
        if let Some(live) = i.live.get_mut(CHAT) {
            let _ = live.writer.write_all(text.as_bytes());
            let _ = live.writer.flush();
        }
    }

    // ---------------------------------------------------------------- monitor

    fn monitor(self: &Arc<Self>) {
        // Hook events and idle agents.
        let mut stops = vec![];
        let mut changed = false;
        let mut usage_ids = vec![];
        let mut stalled = vec![];
        {
            let mut guard = self.lock();
            let i = &mut *guard;
            let Some(project) = i.project.clone() else { return };

            // Working time, and which tasks to re-read usage for.
            let tick = Instant::now();
            let dt = i.last_tick.map(|t| tick - t).unwrap_or_default().as_millis() as u64;
            i.last_tick = Some(tick);
            i.ticks += 1;
            for t in i.board.tasks.iter_mut().filter(|t| t.status == Status::Running) {
                t.active_ms += dt.min(5_000);
            }
            usage_ids.append(&mut i.usage_queue);
            if i.ticks % 25 == 0 {
                usage_ids.extend(i.board.tasks.iter().filter(|t| t.status.active()).map(|t| t.id.clone()));
                i.save();
            }
            let ids: Vec<String> = i.live.keys().cloned().collect();
            for id in ids {
                let path = run_dir(&project).join(format!("{id}.events"));
                if id == CHAT {
                    let Some(live) = i.live.get_mut(&id) else { continue };
                    // Interrupted with Esc, Claude never sends Stop: a silent chat is not working.
                    let silent = live.last_output.elapsed() > Duration::from_secs(60);
                    if let Ok(data) = fs::read(&path) {
                        if (data.len() as u64) > live.events_offset {
                            let new = String::from_utf8_lossy(&data[live.events_offset as usize..]).into_owned();
                            live.events_offset = data.len() as u64;
                            for ev in new.lines() {
                                i.chat_ready = true;
                                let busy = ev == "busy";
                                if (ev == "busy" || ev == "stop") && i.chat_busy != busy {
                                    i.chat_busy = busy;
                                    changed = true;
                                }
                            }
                        }
                    }
                    if silent && i.chat_busy {
                        i.chat_busy = false;
                        changed = true;
                    }
                    continue;
                }
                let headless = i.task(&id).map(|t| t.agent != "claude").unwrap_or(false);
                let Some(live) = i.live.get_mut(&id) else { continue };
                let mut events = vec![];
                if let Ok(data) = fs::read(&path) {
                    if (data.len() as u64) > live.events_offset {
                        let new = String::from_utf8_lossy(&data[live.events_offset as usize..]).into_owned();
                        live.events_offset = data.len() as u64;
                        events.extend(new.lines().map(String::from));
                    }
                }
                let idle = live.last_output.elapsed() > Duration::from_secs(IDLE_SECS) && !live.idle_flagged;
                // A headless agent that went quiet for long may have finished but hung on exit.
                if headless && live.last_output.elapsed() > Duration::from_secs(STALL_SECS) && !live.stall_checked {
                    live.stall_checked = true;
                    stalled.push((id.clone(), live.since));
                }
                if idle {
                    live.idle_flagged = true;
                }
                let status = i.task(&id).map(|t| t.status);
                let title = i.title(&id);
                for ev in events {
                    match ev.as_str() {
                        "stop" if matches!(status, Some(Status::Running | Status::Waiting)) => stops.push(id.clone()),
                        "notify" if status == Some(Status::Running) => {
                            i.set_status(&id, Status::Waiting, crate::idioma::tr("Pide tu atención", "Needs your attention"));
                            i.need(Some(&id), "attention", crate::txt!("«{title}» pide tu atención (permiso o pregunta).", "“{title}” needs your attention (permission or question)."));
                            changed = true;
                        }
                        _ => {}
                    }
                }
                if idle && status == Some(Status::Running) {
                    i.need(Some(&id), "idle", crate::txt!("«{title}» lleva {IDLE_SECS} s sin actividad; puede estar esperándote.", "“{title}” has been idle for {IDLE_SECS} s; it may be waiting for you."));
                    changed = true;
                }
            }
        }
        if self.read_inbox() {
            changed = true;
        }
        if self.read_pizarra_inbox() {
            changed = true;
        }
        if self.reap_play() {
            changed = true;
        }
        self.chat_alert();
        self.desktop_notify();
        for id in stops {
            self.evaluate(&id, false);
        }
        for (id, since) in stalled {
            let (project, base, active, agent) = {
                let i = self.lock();
                let t = i.task(&id);
                (
                    i.project.clone(),
                    t.and_then(|t| t.base.clone()),
                    t.map(|t| t.status.active()).unwrap_or(false),
                    t.map(|t| t.agent.clone()).unwrap_or_default(),
                )
            };
            if let (Some(p), Some(base), true) = (project, base, active) {
                let quota = crate::agents::quota_error(&agent, since, &run_dir(&p).join(format!("{id}.log")));
                if let Some(why) = quota.filter(|_| git::commits_since(&worktree(&p, &id), &base) == 0) {
                    self.agent_out_of_quota(&agent, &why);
                    changed = true;
                } else if git::commits_since(&worktree(&p, &id), &base) > 0 {
                    {
                        let mut i = self.lock();
                        if let Some(live) = i.live.remove(&id) {
                            let mut k = live.killer;
                            let _ = k.kill();
                        }
                        let t = i.title(&id);
                        i.log(crate::txt!("{t}: el agente ya había hecho commit y se quedó parado; Colmena lo cierra y entrega", "{t}: the agent had already committed and got stuck; Colmena closes it and delivers"));
                    }
                    if let Err(err) = self.deliver(&id) {
                        self.fail(&id, &crate::txt!("No se pudo entregar: {err:#}", "Could not deliver: {err:#}"));
                    }
                    changed = true;
                }
            }
        }
        if !usage_ids.is_empty() && self.refresh_usage(&usage_ids) {
            changed = true;
        }
        if changed {
            self.emit();
        }
        self.night_tick();
        self.schedule();
        self.maybe_land();
    }

    /// An agent's account ran out (free limit, credits, rate limit): it hangs instead of exiting. Its running
    /// tasks are closed and, with its pending ones, passed to Claude, which continues in the same worktree.
    /// Colmena does not use that agent again for a few hours.
    fn agent_out_of_quota(self: &Arc<Self>, agent: &str, why: &str) {
        let mut i = self.lock();
        i.board.agent_out.insert(agent.to_string(), now() + AGENT_OUT_SECS);
        let ids: Vec<String> = i
            .board
            .tasks
            .iter()
            .filter(|t| t.agent == agent && matches!(t.status, Status::Pending | Status::Running | Status::Waiting))
            .map(|t| t.id.clone())
            .collect();
        let mut moved = vec![];
        for id in &ids {
            if let Some(live) = i.live.remove(id) {
                let mut k = live.killer;
                let _ = k.kill();
            }
            if let Some(t) = i.task_mut(id) {
                t.agent = FALLBACK_AGENT.into();
                t.handoff = t.base.is_some();
                t.status = Status::Pending;
                t.note = crate::txt!("{agent} sin uso disponible: sigue {FALLBACK_AGENT}", "{agent} has no usage left: {FALLBACK_AGENT} continues");
                moved.push(format!("«{}»", t.title));
            }
            i.clear_needs(id);
        }
        let name = match agent {
            "opencode" => "OpenCode",
            "kilo" => "Kilo",
            "codex" => "Codex",
            "local" => crate::idioma::tr("El modelo local", "The local model"),
            other => other,
        };
        let hours = AGENT_OUT_SECS / 3600;
        let msg = crate::txt!(
            "{name} se ha quedado sin uso disponible ({why}). {} {} a Claude, que sigue desde lo que ya había hecho. \
Colmena no usará {name} durante {hours} h.",
            "{name} has run out of usage ({why}). {} {} to Claude, which continues from what was already done. \
Colmena will not use {name} for {hours} h.",
            if moved.len() == 1 { crate::idioma::tr("Paso", "Handing") } else { crate::idioma::tr("Paso estas tareas", "Handing these tasks") },
            moved.join(", ")
        );
        i.log(msg.clone());
        i.chat_note(msg.clone(), true);
        i.notify(msg);
        i.save();
        drop(i);
        self.emit();
    }

    /// Re-reads the usage of some tasks. Returns true if anything changed.
    fn refresh_usage(&self, ids: &[String]) -> bool {
        let (project, items) = {
            let i = self.lock();
            let Some(p) = i.project.clone() else { return false };
            let mut seen = std::collections::HashSet::new();
            let items: Vec<(String, String)> = ids
                .iter()
                .filter(|id| seen.insert(id.to_string()))
                .filter_map(|id| i.task(id).map(|t| (t.id.clone(), t.agent.clone())))
                .collect();
            (p, items)
        };
        let read: Vec<(String, crate::usage::Usage)> = items
            .into_iter()
            .map(|(id, agent)| {
                let u = crate::usage::task_usage(&agent, &worktree(&project, &id));
                (id, u)
            })
            .collect();
        let mut i = self.lock();
        let mut changed = false;
        for (id, u) in read {
            if let Some(t) = i.task_mut(&id) {
                // A removed record never lowers what was already counted.
                if u != t.usage && u.cost + (u.input + u.output) as f64 >= t.usage.cost + (t.usage.input + t.usage.output) as f64 {
                    t.usage = u;
                    changed = true;
                }
            }
        }
        if changed {
            i.save();
        }
        changed
    }

    // ---------------------------------------------------------------- review

    pub fn task_diff(&self, id: &str) -> Result<String> {
        let (project, task) = {
            let i = self.lock();
            (i.dir()?, i.task(id).cloned().ok_or_else(|| anyhow!("tarea desconocida"))?)
        };
        let base = task.base.clone().ok_or_else(|| crate::anyhow_txt!("la tarea no tiene rama todavía", "the task has no branch yet"))?;
        let stat = git(&project, &["diff", "--stat", &base, &task.branch()])?;
        let mut diff = git(&project, &["diff", &base, &task.branch()])?;
        if diff.len() > 600_000 {
            let mut cut = 600_000;
            while !diff.is_char_boundary(cut) {
                cut -= 1;
            }
            diff.truncate(cut);
            diff.push_str(crate::idioma::tr("\n… (diff recortado)", "\n… (diff cut short)"));
        }
        Ok(format!("{stat}\n\n{diff}"))
    }

    pub fn approve_review(&self, id: &str) {
        let mut i = self.lock();
        if i.task(id).map(|t| t.status) != Some(Status::Review) {
            return;
        }
        if let Some(t) = i.task_mut(id) {
            t.status = Status::Delivered;
            t.delivered_at = now();
            t.note = crate::idioma::tr("Aprobada; en cola para integrar", "Approved; queued to merge").into();
        }
        i.clear_needs(id);
        let t = i.title(id);
        i.log(crate::txt!("Aprobada por ti: {t}", "Approved by you: {t}"));
        i.save();
        drop(i);
        self.emit();
    }

    pub fn reject_review(self: &Arc<Self>, id: &str, comment: &str) {
        let title = {
            let mut i = self.lock();
            if i.task(id).map(|t| t.status) != Some(Status::Review) {
                return;
            }
            i.clear_needs(id);
            let t = i.title(id);
            i.log(format!("Pides cambios: {t}"));
            t
        };
        let comment = comment.split_whitespace().collect::<Vec<_>>().join(" ");
        let msg = format!(
            "Colmena: el usuario revisó tu entrega «{title}» y pide cambios: {comment} Haz los cambios y vuelve a hacer commit de todo cuando termines."
        );
        self.resume_with(id, msg, crate::idioma::tr("Cambios pedidos en la revisión", "Changes requested in the review"));
    }

    /// Wakes a task's agent with a message: typed into its terminal if it is still
    /// open, or by starting it again on its session.
    fn resume_with(self: &Arc<Self>, id: &str, msg: String, note: &str) {
        let has_live = {
            let mut i = self.lock();
            i.set_status(id, Status::Running, note);
            i.save();
            i.live.contains_key(id)
        };
        self.emit();
        if has_live {
            let e = self.clone();
            let id = id.to_string();
            thread::spawn(move || {
                e.pty_write(&id, &msg);
                thread::sleep(Duration::from_millis(400));
                e.pty_write(&id, "\r");
            });
        } else if let Err(err) = self.spawn_worker(id, Some(msg)) {
            self.fail(id, &format!("{err:#}"));
        }
    }

    // ----------------------------------------------------------- night shift

    pub fn set_paused(&self, paused: bool) {
        let mut i = self.lock();
        i.board.paused = paused;
        i.log(if paused { crate::idioma::tr("En pausa: no arrancará ninguna tarea nueva", "Paused: no new task will start") } else { crate::idioma::tr("Reanudado", "Resumed") });
        i.save();
        drop(i);
        self.emit();
    }

    pub fn night_start(
        self: &Arc<Self>,
        objectives: Vec<String>,
        agent: String,
        until: &str,
        max_tasks: u32,
        max_cost: f64,
    ) -> Result<()> {
        use chrono::{Local, NaiveTime, TimeZone};
        let objectives: Vec<String> = objectives.into_iter().map(|o| o.trim().to_string()).filter(|o| !o.is_empty()).collect();
        let time = NaiveTime::parse_from_str(until.trim(), "%H:%M").map_err(|_| crate::anyhow_txt!("Hora no válida: usa HH:MM", "Invalid time: use HH:MM"))?;
        let now_l = Local::now();
        let mut end = Local
            .from_local_datetime(&now_l.date_naive().and_time(time))
            .earliest()
            .ok_or_else(|| crate::anyhow_txt!("Hora no válida", "Invalid time"))?;
        if end <= now_l {
            end += chrono::Duration::days(1);
        }
        let mut i = self.lock();
        i.dir()?;
        if i.board.night.is_some() {
            crate::bail_txt!("Ya hay un turno de noche en marcha", "A night shift is already running");
        }
        let start_cost = i.total_cost();
        i.board.night = Some(Night {
            objectives: objectives.clone(),
            agent,
            until: end.timestamp() as u64,
            max_tasks,
            max_cost,
            started_at: now(),
            start_cost,
            planned: 0,
            tasks: vec![],
        });
        i.board.paused = false;
        i.log(crate::txt!(
            "Turno de noche hasta las {}: {} objetivo(s)", "Night shift until {}: {} goal(s)",
            end.format("%H:%M"),
            objectives.len()
        ));
        i.save();
        drop(i);
        self.emit();
        Ok(())
    }

    pub fn night_stop(self: &Arc<Self>) {
        self.end_night(crate::idioma::tr("lo terminaste tú", "you ended it"));
    }

    fn night_tick(self: &Arc<Self>) {
        enum Step {
            Nothing,
            Plan(String, String),
            End(&'static str),
        }
        let step = {
            let mut i = self.lock();
            let spent = i.total_cost();
            let planning = i.planning;
            let tasks = i.board.tasks.clone();
            let Some(n) = i.board.night.as_mut() else { return };
            let spent = spent - n.start_cost;
            let busy = tasks.iter().any(|t| {
                n.tasks.contains(&t.id)
                    && matches!(t.status, Status::Pending | Status::Running | Status::Delivered | Status::Landing)
            });
            let more_objectives = n.planned < n.objectives.len();
            let room = n.max_tasks == 0 || (n.tasks.len() as u32) < n.max_tasks;
            if now() >= n.until {
                Step::End(crate::idioma::tr("llegó la hora de parar", "it was time to stop"))
            } else if n.max_cost > 0.0 && spent >= n.max_cost {
                Step::End(crate::idioma::tr("se alcanzó el presupuesto", "the budget was reached"))
            } else if !planning && more_objectives && room {
                let o = n.objectives[n.planned].clone();
                n.planned += 1;
                Step::Plan(o, n.agent.clone())
            } else if !planning && !busy && (!more_objectives || !room) {
                Step::End(crate::idioma::tr("no queda trabajo que pueda hacer sin ti", "there is no work left that can be done without you"))
            } else {
                Step::Nothing
            }
        };
        match step {
            Step::Nothing => {}
            Step::Plan(objective, agent) => {
                if let Err(err) = self.plan(objective, Some(agent)) {
                    self.lock().log(crate::txt!("Turno de noche: {err:#}", "Night shift: {err:#}"));
                }
            }
            Step::End(why) => self.end_night(why),
        }
    }

    fn end_night(self: &Arc<Self>, why: &str) {
        let ids: Vec<String> = match &self.lock().board.night {
            Some(n) => n.tasks.clone(),
            None => return,
        };
        self.refresh_usage(&ids);
        let (project, report) = {
            let mut i = self.lock();
            let Some(night) = i.board.night.take() else { return };
            i.board.paused = true;
            // Agents still working stop; their worktrees stay, and they resume later.
            let running: Vec<String> = i
                .board
                .tasks
                .iter()
                .filter(|t| t.status == Status::Running)
                .map(|t| t.id.clone())
                .collect();
            for id in &running {
                if let Some(live) = i.live.remove(id) {
                    let mut k = live.killer;
                    let _ = k.kill();
                }
                i.set_status(id, Status::Pending, crate::idioma::tr("Parada al acabar la noche; seguirá al reanudar", "Stopped when the night ended; will continue when resumed"));
            }
            let report = night_report(&i.board.tasks, &night, why, i.total_cost() - night.start_cost);
            i.log(crate::txt!("Fin del turno de noche: {why}", "Night shift over: {why}"));
            (i.project.clone(), report)
        };
        if let Some(p) = project {
            let dir = p.join(".colmena/reports");
            let _ = fs::create_dir_all(&dir);
            let file = dir.join(format!("{}.md", chrono::Local::now().format("%Y-%m-%d-%H%M")));
            if fs::write(&file, report).is_ok() {
                let mut i = self.lock();
                i.board.unread_report = Some(file.display().to_string());
                i.need(None, "report", crate::idioma::tr("El turno de noche ha terminado: tienes el informe listo.", "The night shift is over: your report is ready.").into());
            }
        }
        self.lock().save();
        self.emit();
    }

    pub fn reports(&self) -> Vec<String> {
        let Some(p) = self.lock().project.clone() else { return vec![] };
        let mut list: Vec<String> = fs::read_dir(p.join(".colmena/reports"))
            .map(|d| d.flatten().map(|e| e.path().display().to_string()).filter(|f| f.ends_with(".md")).collect())
            .unwrap_or_default();
        list.sort();
        list.reverse();
        list
    }

    pub fn read_report(&self, path: &str) -> Result<String> {
        let p = self.lock().dir()?;
        let path = PathBuf::from(path);
        if !path.starts_with(p.join(".colmena/reports")) {
            crate::bail_txt!("Ese informe no es de este proyecto", "That report is not from this project");
        }
        let text = fs::read_to_string(&path)?;
        let mut i = self.lock();
        if i.board.unread_report.as_deref() == Some(&*path.display().to_string()) {
            i.board.unread_report = None;
            i.needs.retain(|n| n.kind != "report");
            i.save();
            drop(i);
            self.emit();
        }
        Ok(text)
    }

    fn schedule(self: &Arc<Self>) {
        let start: Vec<String> = {
            let mut i = self.lock();
            // While the planner adds tasks, their deps are not wired yet: wait for it.
            if i.project.is_none() || i.board.paused || i.planning {
                return;
            }
            let max = i.board.settings.max_agents.max(1);
            let mut active = i.board.tasks.iter().filter(|t| t.status.active()).count();
            let mut held: Vec<Vec<String>> = i
                .board
                .tasks
                .iter()
                .filter(|t| t.status.holds_files())
                .map(|t| t.files.clone())
                .collect();
            let mut picked = vec![];
            for t in &i.board.tasks {
                if active >= max {
                    break;
                }
                if t.status != Status::Pending {
                    continue;
                }
                // The final review does not wait for tasks you cancelled.
                let deps_ok = t.deps.iter().all(|d| {
                    i.task(d)
                        .map(|x| x.status == Status::Landed || (t.final_review && x.status == Status::Cancelled))
                        .unwrap_or(true)
                });
                if !deps_ok || held.iter().any(|h| overlaps(h, &t.files)) {
                    continue;
                }
                held.push(t.files.clone());
                picked.push(t.id.clone());
                active += 1;
            }
            for id in &picked {
                i.set_status(id, Status::Running, crate::idioma::tr("Arrancando…", "Starting…"));
            }
            picked
        };
        for id in start {
            let e = self.clone();
            thread::spawn(move || {
                if let Err(err) = e.spawn_worker(&id, None) {
                    e.fail(&id, &format!("{err:#}"));
                }
            });
        }
    }

    // ---------------------------------------------------------------- landing

    fn maybe_land(self: &Arc<Self>) {
        let project = {
            let i = self.lock();
            // The orchestrator chat is editing main: merging now would mix its half-done work in.
            if i.landing.is_some() || i.chat_busy || !i.board.tasks.iter().any(|t| t.status == Status::Delivered) {
                return;
            }
            match i.project.clone() {
                Some(p) => p,
                None => return,
            }
        };
        if git::is_dirty(&project, false).unwrap_or(true) {
            let mut i = self.lock();
            if i.need(None, "dirty", crate::idioma::tr("Tu copia de trabajo tiene cambios sin commit: haz commit o stash para que Colmena pueda integrar las entregas.", "Your working copy has uncommitted changes: commit or stash them so Colmena can merge the deliveries.").into()) {
                drop(i);
                self.emit();
            }
            return;
        }
        let id = {
            let mut i = self.lock();
            i.needs.retain(|n| !(n.kind == "dirty" && n.task_id.is_none()));
            if i.landing.is_some() {
                return;
            }
            let Some(id) = i
                .board
                .tasks
                .iter()
                .filter(|t| t.status == Status::Delivered)
                .min_by_key(|t| t.delivered_at)
                .map(|t| t.id.clone())
            else {
                return;
            };
            i.landing = Some(id.clone());
            i.set_status(&id, Status::Landing, crate::idioma::tr("Integrando…", "Merging…"));
            id
        };
        self.emit();
        let e = self.clone();
        thread::spawn(move || e.land(&id, &project));
    }

    fn land(self: &Arc<Self>, id: &str, project: &Path) {
        let (task, check) = {
            let i = self.lock();
            (i.task(id).cloned(), i.board.settings.check_cmd.clone())
        };
        let Some(task) = task else {
            self.lock().landing = None;
            return;
        };
        let main = git::current_branch(project).unwrap_or_else(|| "HEAD".into());
        let msg = format!("colmena: {} ({})", task.title, task.branch());

        let merge = || git(project, &["merge", "--no-ff", "--no-edit", "-m", &msg, &task.branch()]);
        let merged = merge().or_else(|err| {
            if !blocked_by_local_files(&err) {
                return Err(err);
            }
            git::with_duplicates_aside(project, &task.branch(), merge).unwrap_or(Err(err))
        });
        if let Err(err) = merged.and_then(|_| Ok(())).or_else(|err| resolve_ignored_conflicts(project, &msg).map_err(|_| err)) {
            let _ = git(project, &["merge", "--abort"]);
            let blocked = blocked_by_local_files(&err);
            let err = format!("{err:#}");
            if blocked {
                let mut i = self.lock();
                i.landing = None;
                i.set_status(id, Status::Delivered, crate::idioma::tr("Esperando a que tu copia de trabajo esté limpia", "Waiting for your working copy to be clean"));
                i.need(Some(id), "dirty", crate::txt!("No se puede integrar «{}»: tienes archivos locales que se sobrescribirían.", "Cannot merge “{}”: you have local files that would be overwritten.", task.title));
                drop(i);
                self.emit();
                return;
            }
            self.send_back(id, &main, crate::idioma::tr("hubo un conflicto al integrarla en la rama principal", "there was a conflict when merging it into the main branch"), &err);
            return;
        }

        if !check.trim().is_empty() {
            {
                let mut i = self.lock();
                i.set_status(id, Status::Landing, crate::idioma::tr("Ejecutando la comprobación…", "Running the check…"));
            }
            self.emit();
            let out = Command::new("sh")
                .args(["-c", &format!("{check} 2>&1")])
                .current_dir(project)
                .stdin(Stdio::null())
                .output();
            let (ok, text) = match out {
                Ok(o) => (o.status.success(), String::from_utf8_lossy(&o.stdout).into_owned()),
                Err(e) => (false, e.to_string()),
            };
            // The tree was clean before the merge, so whatever tracked file changed now was
            // the check's doing (build caches, lockfiles): left there it blocks every landing.
            let _ = git(project, &["checkout", "--", "."]);
            if !ok {
                let reverted = git(project, &["revert", "-m", "1", "--no-edit", "HEAD"]);
                if let Err(err) = reverted {
                    let mut i = self.lock();
                    i.need(None, "revert", crate::txt!("No se pudo revertir la integración de «{}»: {err:#}", "Could not revert the merge of “{}”: {err:#}", task.title));
                }
                self.send_back(id, &main, crate::idioma::tr("la comprobación falló tras integrarla (Colmena revirtió la integración)", "the check failed after merging it (Colmena reverted the merge)"), &tail(&strip_ansi(&text), 6000));
                return;
            }
        }

        let mut i = self.lock();
        i.landing = None;
        if let Some(live) = i.live.remove(id) {
            let mut k = live.killer;
            let _ = k.kill();
        }
        i.set_status(id, Status::Landed, "");
        i.usage_queue.push(id.to_string());
        i.clear_needs(id);
        i.log(format!("Integrada en {main}: {}", task.title));
        let capture = crate::assets::can_capture(project);
        if task.final_review {
            i.chat_note(crate::txt!("OBJETIVO TERMINADO: se integró «{}», con sus correcciones", "GOAL DONE: “{}” was merged, with its fixes", task.title), true);
        } else {
            i.chat_note(crate::txt!("Integrada la tarea {id} «{}»", "Merged task {id} “{}”", task.title), false);
        }
        if i.board.tasks.iter().all(|t| matches!(t.status, Status::Landed | Status::Cancelled)) {
            i.chat_note(crate::idioma::tr("Todas las tareas del tablero están terminadas", "Every task on the board is done"), true);
        }
        i.save();
        drop(i);
        let wt = worktree(project, id);
        let _ = git(project, &["worktree", "remove", "--force", &wt.display().to_string()]);
        let _ = git(project, &["branch", "-D", &task.branch()]);
        self.emit();
        // A history of how the game looks, one set per landing.
        if capture {
            let _ = self.capture(&crate::txt!("Tras integrar «{}»", "After merging “{}”", task.title));
        }
        self.maybe_install(project, false);
    }

    // ----------------------------------------------------------------- assets

    /// Generates an asset into the main checkout from the gallery, and commits it so the
    /// agents' new worktrees have it. `kind`: "imagen" or "3d".
    pub fn asset_generate(self: &Arc<Self>, kind: &str, prompt: &str, path: &str, opts: Vec<String>, tag: Option<String>) -> Result<()> {
        self.asset_batch(kind, vec![AssetJob { prompt: prompt.into(), path: path.into(), tag }], opts)
    }

    /// Generates assets one after another (ComfyUI holds one model in memory at a time), in the background.
    /// An empty path keeps the result only in the gallery (ideas from the whiteboard); a path also writes it
    /// into the project and commits it.
    pub fn asset_batch(self: &Arc<Self>, kind: &str, jobs: Vec<AssetJob>, opts: Vec<String>) -> Result<()> {
        let project = self.lock().dir()?;
        let ext = if kind == "3d" { "glb" } else { "png" };
        let mut checked = vec![];
        for j in jobs {
            if j.prompt.trim().is_empty() {
                crate::bail_txt!("Describe qué quieres generar", "Describe what you want to generate");
            }
            let target = if j.path.trim().is_empty() { None } else { Some(crate::assets::check_target(&j.path, ext)?) };
            checked.push((j.prompt.trim().to_string(), target, j.tag));
        }
        if checked.is_empty() {
            crate::bail_txt!("No hay nada que generar", "There is nothing to generate");
        }
        let kind = if kind == "3d" { "3d" } else { "imagen" }.to_string();
        {
            let mut i = self.lock();
            i.assets_running += checked.len() as u32;
            i.log(if checked.len() == 1 {
                crate::txt!("Assets: generando {}…", "Assets: generating {}…", checked[0].1.as_deref().unwrap_or(crate::idioma::tr("para la galería", "for the gallery")))
            } else {
                crate::txt!("Assets: generando un lote de {}…", "Assets: generating a batch of {}…", checked.len())
            });
        }
        self.emit();
        let e = self.clone();
        thread::spawn(move || {
            let (mut ok, mut failed) = (vec![], vec![]);
            for (prompt, target, tag) in checked {
                let mut args = vec![kind.clone(), prompt.clone()];
                if let Some(t) = &target {
                    args.extend(["-o".to_string(), t.clone()]);
                }
                if let Some(t) = &tag {
                    args.extend(["--etiqueta".to_string(), t.clone()]);
                }
                args.extend(opts.iter().cloned());
                let out = Command::new("colmena-asset").args(&args).current_dir(&project).stdin(Stdio::null()).output();
                let name = target.clone().unwrap_or_else(|| short(&prompt, 40));
                let result = match out {
                    Ok(o) if o.status.success() => Ok(target.as_ref().is_some_and(|t| {
                        git(&project, &["add", "--", t])
                            .and_then(|_| git(&project, &["commit", "-q", "--no-verify", "-m", &format!("colmena: asset {t}"), "--", t]))
                            .is_ok()
                    })),
                    Ok(o) => Err(tail(&String::from_utf8_lossy(&o.stderr), 600)),
                    Err(err) => Err(err.to_string()),
                };
                let mut i = e.lock();
                i.assets_running = i.assets_running.saturating_sub(1);
                match result {
                    Ok(committed) => {
                        i.log(format!("Assets: {name} listo{}", if committed { " (con commit)" } else { "" }));
                        ok.push(name);
                    }
                    Err(err) => {
                        i.need(None, "asset", crate::txt!("No se pudo generar {name}: {err}", "Could not generate {name}: {err}"));
                        i.log(crate::txt!("Assets: falló {name}", "Assets: {name} failed"));
                        failed.push(name);
                    }
                }
                drop(i);
                e.emit();
            }
            if !ok.is_empty() {
                let mut i = e.lock();
                i.chat_note(crate::txt!("El usuario generó desde Colmena: {}", "The user generated from Colmena: {}", ok.join(", ")), false);
                if ok.len() + failed.len() > 1 {
                    i.notify(crate::txt!("Lote de assets terminado: {} listos{}", "Asset batch finished: {} ready{}", ok.len(), if failed.is_empty() { String::new() } else { crate::txt!(", {} fallaron", ", {} failed", failed.len()) }));
                }
            }
        });
        Ok(())
    }

    /// Screenshots of the main checkout, into the gallery. `note`: what they show.
    pub fn capture(self: &Arc<Self>, note: &str) -> Result<()> {
        let project = self.lock().dir()?;
        if !crate::assets::can_capture(&project) {
            crate::bail_txt!("Las capturas solo funcionan en proyectos de Godot, y necesitan gamescope", "Screenshots only work in Godot projects, and need gamescope");
        }
        {
            let mut i = self.lock();
            i.assets_running += 1;
        }
        self.emit();
        let e = self.clone();
        let note = note.to_string();
        thread::spawn(move || {
            let out = Command::new("colmena-captura").args(["--nota", &note]).current_dir(&project).stdin(Stdio::null()).output();
            let mut i = e.lock();
            i.assets_running = i.assets_running.saturating_sub(1);
            match out {
                Ok(o) if o.status.success() => {
                    let text = String::from_utf8_lossy(&o.stdout).into_owned();
                    let errors = !(text.contains("no escribió errores") || text.contains("wrote no errors"));
                    i.log(crate::txt!("Capturas: {note}{}", "Screenshots: {note}{}", if errors { crate::idioma::tr(" (el juego escribió errores)", " (the game wrote errors)") } else { "" }));
                }
                Ok(o) => {
                    i.log(crate::txt!("Capturas: no se pudieron sacar: {}", "Screenshots: could not take them: {}", tail(&String::from_utf8_lossy(&o.stderr), 300)));
                }
                Err(err) => i.log(format!("Capturas: {err}")),
            }
            drop(i);
            e.emit();
        });
        Ok(())
    }

    pub fn pizarra_read(&self) -> Result<String> {
        Ok(crate::assets::pizarra_read(&self.lock().dir()?))
    }

    pub fn pizarra_write(&self, json: &str) -> Result<()> {
        crate::assets::pizarra_write(&self.lock().dir()?, json)
    }

    pub fn pizarra_image(&self, data_url: &str) -> Result<String> {
        crate::assets::pizarra_image(&self.lock().dir()?, data_url)
    }

    pub fn pizarra_file(&self, name: &str) -> Result<String> {
        crate::assets::pizarra_file(&self.lock().dir()?, name)
    }

    pub fn assets_list(&self) -> Result<Vec<serde_json::Value>> {
        Ok(crate::assets::list(&self.lock().dir()?))
    }

    pub fn asset_jobs(&self) -> Result<Vec<serde_json::Value>> {
        Ok(crate::assets::jobs(&self.lock().dir()?))
    }

    pub fn asset_style(&self) -> Result<String> {
        Ok(crate::assets::style(&self.lock().dir()?))
    }

    pub fn set_asset_style(&self, text: &str) -> Result<()> {
        let mut i = self.lock();
        crate::assets::set_style(&i.dir()?, text)?;
        i.log(crate::idioma::tr("Assets: estilo del proyecto guardado", "Assets: project style saved"));
        Ok(())
    }

    pub fn asset_data(&self, name: &str) -> Result<String> {
        crate::assets::data_url(&self.lock().dir()?, name)
    }

    // ------------------------------------------------------------------- play

    /// Opens the project's main checkout to try it: the latest integrated work.
    pub fn play(&self) -> Result<()> {
        let mut i = self.lock();
        let project = i.dir()?;
        if i.play.is_some() {
            crate::bail_txt!("El juego ya está abierto", "The game is already open");
        }
        let cmd = play_command(&project, &i.board.settings)
            .ok_or_else(|| crate::anyhow_txt!("No sé cómo abrir este proyecto: pon el comando en Ajustes → «Comando para jugar»", "I do not know how to open this project: set the command in Settings → “Play command”"))?;
        let log = fs::File::create(run_dir(&project).join("jugar.log"))?;
        use std::os::unix::process::CommandExt;
        let child = Command::new("sh")
            .args(["-c", &format!("exec {cmd}")])
            .current_dir(&project)
            .stdin(Stdio::null())
            .stdout(log.try_clone()?)
            .stderr(log)
            .process_group(0)
            .spawn()
            .with_context(|| crate::txt!("no se pudo ejecutar «{cmd}»", "could not run “{cmd}”"))?;
        i.play = Some(child);
        i.log(format!("Jugar: {cmd}"));
        drop(i);
        self.emit();
        Ok(())
    }

    /// Closes the game opened with "Jugar" (and anything it started).
    pub fn stop_play(&self) {
        let mut i = self.lock();
        if let Some(mut child) = i.play.take() {
            let _ = Command::new("kill").args(["-TERM", "--", &format!("-{}", child.id())]).status();
            let _ = child.kill();
            let _ = child.wait();
        }
        drop(i);
        self.emit();
    }

    /// Notices when the game was closed from its own window. Returns true if it was.
    fn reap_play(&self) -> bool {
        let mut i = self.lock();
        let ended = match i.play.as_mut() {
            Some(c) => c.try_wait().map(|s| s.is_some()).unwrap_or(true),
            None => false,
        };
        if ended {
            let code = i.play.take().and_then(|mut c| c.wait().ok()).and_then(|s| s.code());
            if code.is_some_and(|c| c != 0) {
                i.log(crate::txt!("Jugar: el juego terminó con error ({}); mira .colmena/run/jugar.log", "Play: the game ended with an error ({}); see .colmena/run/jugar.log", code.unwrap_or(-1)));
            }
        }
        ended
    }

    /// Installs now, even if some task is still open.
    pub fn install_now(self: &Arc<Self>) -> Result<()> {
        let project = self.lock().dir()?;
        self.maybe_install(&project, true);
        Ok(())
    }

    /// Once every task is integrated, installs the result: the install command from the
    /// settings, or the project's ./instalar.sh. Each commit is installed only once.
    fn maybe_install(self: &Arc<Self>, project: &Path, force: bool) {
        let cmd = {
            let mut i = self.lock();
            let s = &i.board.settings;
            let done = !i.board.tasks.is_empty()
                && i.board.tasks.iter().all(|t| matches!(t.status, Status::Landed | Status::Cancelled));
            if !force && (!s.auto_install || !done) {
                return;
            }
            let Ok(head) = git(project, &["rev-parse", "HEAD"]) else { return };
            if !force && head == i.board.installed_head {
                return;
            }
            let cmd = if !s.install_cmd.trim().is_empty() {
                s.install_cmd.clone()
            } else if project.join("instalar.sh").is_file() {
                "sh ./instalar.sh".to_string()
            } else {
                i.board.installed_head = head;
                i.log(crate::idioma::tr("Todo integrado. No hay instalar.sh ni comando de instalación: no se instala nada", "Everything merged. There is no instalar.sh or install command: nothing to install"));
                i.save();
                drop(i);
                self.emit();
                return;
            };
            i.board.installed_head = head;
            i.log(crate::txt!("Todo integrado: instalando ({cmd})…", "Everything merged: installing ({cmd})…"));
            i.save();
            cmd
        };
        self.emit();
        let e = self.clone();
        let project = project.to_path_buf();
        thread::spawn(move || {
            let out = Command::new("sh")
                .args(["-c", &format!("{cmd} 2>&1")])
                .current_dir(&project)
                .stdin(Stdio::null())
                .output();
            // Like the check: what the install changed in tracked files must not block landings.
            let _ = git(&project, &["checkout", "--", "."]);
            let name = project.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            let (ok, code, text) = match out {
                Ok(o) => (o.status.success(), o.status.code(), String::from_utf8_lossy(&o.stdout).into_owned()),
                Err(err) => (false, None, err.to_string()),
            };
            let mut i = e.lock();
            if code == Some(INSTALL_LATER) {
                // Not installed: let a later landing or the retry install this commit.
                i.board.installed_head.clear();
                i.needs.retain(|n| n.kind != "install" && n.kind != "installed");
                let why = tail(&strip_ansi(&text), 400);
                i.log(crate::txt!("Instalación aplazada: {name} (se reintenta cada {} min)", "Installation postponed: {name} (retrying every {} min)", INSTALL_RETRY.as_secs() / 60));
                let msg = crate::txt!(
                    "La instalación de {name} quedó APLAZADA, no se ha instalado nada. Colmena la reintentará sola cada {} min.\n{why}", "The installation of {name} was POSTPONED, nothing was installed. Colmena will retry it every {} min.\n{why}",
                    INSTALL_RETRY.as_secs() / 60
                );
                if i.need(None, "install_wait", msg.clone()) {
                    i.chat_note(msg, false);
                }
                let schedule = !i.install_retry;
                i.install_retry = true;
                i.save();
                drop(i);
                e.emit();
                if schedule {
                    let e = e.clone();
                    thread::spawn(move || {
                        thread::sleep(INSTALL_RETRY);
                        let same = {
                            let mut i = e.lock();
                            i.install_retry = false;
                            i.project.as_deref() == Some(project.as_path())
                        };
                        if same {
                            e.maybe_install(&project, false);
                        }
                    });
                }
                return;
            }
            i.needs.retain(|n| n.kind != "install_wait");
            if ok {
                i.log(format!("Instalado: {name}"));
                i.chat_note(crate::txt!("Colmena instaló {name} con lo último integrado", "Colmena installed {name} with the latest merged work"), false);
                i.needs.retain(|n| n.kind != "install" && n.kind != "installed");
                i.need(None, "installed", crate::txt!("{name} está instalado con lo último que hizo el equipo.", "{name} is installed with the team's latest work."));
                notify(&crate::txt!("{name} instalado", "{name} installed"), crate::idioma::tr("El equipo terminó y Colmena lo ha instalado.", "The team finished and Colmena has installed it."));
            } else {
                // Let the next landing try again.
                i.board.installed_head.clear();
                i.needs.retain(|n| n.kind != "install" && n.kind != "installed");
                i.log(crate::txt!("Falló la instalación de {name}", "The installation of {name} failed"));
                i.chat_note(crate::txt!("FALLÓ la instalación de {name}:\n{}", "The installation of {name} FAILED:\n{}", tail(&strip_ansi(&text), 800)), true);
                i.need(None, "install", crate::txt!("No se pudo instalar {name}:\n{}", "Could not install {name}:\n{}", tail(&strip_ansi(&text), 1500)));
                notify(&crate::txt!("No se pudo instalar {name}", "Could not install {name}"), crate::idioma::tr("Mira el aviso en Colmena.", "See the notice in Colmena."));
            }
            i.save();
            drop(i);
            e.emit();
        });
    }

    fn send_back(self: &Arc<Self>, id: &str, main: &str, reason: &str, details: &str) {
        let (project, attempts, max, title) = {
            let mut i = self.lock();
            i.landing = None;
            let max = i.board.settings.max_attempts.max(1);
            let Some(t) = i.task_mut(id) else { return };
            t.attempts += 1;
            let a = t.attempts;
            let title = t.title.clone();
            i.log(format!("Devuelta ({a}/{max}): {title}: {reason}"));
            i.chat_note(crate::txt!("Devuelta a su agente ({a}/{max}) la tarea {id} «{title}»: {reason}", "Task {id} “{title}” sent back to its agent ({a}/{max}): {reason}"), false);
            (i.project.clone(), a, max, title)
        };
        let Some(project) = project else { return };
        if attempts >= max {
            self.fail(id, &format!("{reason}; agotados {max} intentos"));
            return;
        }
        let file = worktree(&project, id).join(".colmena/feedback.md");
        let _ = fs::create_dir_all(file.parent().unwrap());
        let _ = fs::write(&file, format!("# Entrega devuelta: {title}\n\nMotivo: {reason}\n\n```\n{details}\n```\n"));
        let msg = format!(
            "Colmena: tu entrega no se pudo integrar: {reason}. Lee los detalles en .colmena/feedback.md. Integra la rama principal en la tuya con `git merge {main}`, arregla el problema y haz commit de todo cuando termines."
        );
        self.resume_with(id, msg, &format!("Devuelta: {reason}"));
    }
}

fn money(v: f64) -> String {
    if crate::idioma::english() {
        return format!("${:.2}", v.max(0.0));
    }
    format!("{:.2} $", v.max(0.0)).replace('.', ",")
}

fn fmt_ms(ms: u64) -> String {
    let m = ms / 60_000;
    if m == 0 {
        return crate::idioma::tr("menos de 1 min", "less than 1 min").into();
    }
    if m >= 60 { format!("{} h {} min", m / 60, m % 60) } else { format!("{m} min") }
}

fn night_report(tasks: &[Task], n: &Night, why: &str, spent: f64) -> String {
    use chrono::{Local, TimeZone};
    let fmt = |t: u64| Local.timestamp_opt(t as i64, 0).single().map(|d| d.format("%H:%M").to_string()).unwrap_or_default();
    let mine: Vec<&Task> = tasks.iter().filter(|t| n.tasks.contains(&t.id)).collect();
    let tokens: u64 = mine.iter().map(|t| t.usage.input + t.usage.output + t.usage.cache_read + t.usage.cache_write).sum();
    let work: u64 = mine.iter().map(|t| t.active_ms).sum();
    let mut out = crate::txt!(
        "# Informe de la noche · {}\n\nDe {} a {} · Terminó porque {why}.\n\nCoste (equivalente API): {} · {} tokens · {} de trabajo de agentes\n", "# Night report · {}\n\nFrom {} to {} · Ended because {why}.\n\nCost (API equivalent): {} · {} tokens · {} of agent work\n",
        Local::now().format("%d/%m/%Y"),
        fmt(n.started_at),
        fmt(now()),
        money(spent),
        tokens,
        fmt_ms(work),
    );
    let section = |out: &mut String, title: &str, list: Vec<&&Task>, detail: &dyn Fn(&Task) -> String| {
        if list.is_empty() {
            return;
        }
        out.push_str(&format!("\n## {title} ({})\n\n", list.len()));
        for t in list {
            out.push_str(&format!("- **{}** · {}\n", t.title, detail(t)));
        }
    };
    let cost = |t: &Task| format!("{} · {}", money(t.usage.cost), fmt_ms(t.active_ms));
    section(&mut out, crate::idioma::tr("Integradas", "Merged"), mine.iter().filter(|t| t.status == Status::Landed).collect(), &cost);
    section(&mut out, crate::idioma::tr("Esperan tu revisión", "Waiting for your review"), mine.iter().filter(|t| t.status == Status::Review).collect(), &|t: &Task| t.review_reason.clone());
    section(&mut out, crate::idioma::tr("Te esperan", "Waiting for you"), mine.iter().filter(|t| t.status == Status::Waiting).collect(), &|t: &Task| t.note.clone());
    section(&mut out, crate::idioma::tr("Fallidas", "Failed"), mine.iter().filter(|t| t.status == Status::Failed).collect(), &|t: &Task| t.note.clone());
    section(
        &mut out,
        crate::idioma::tr("Sin terminar", "Unfinished"),
        mine.iter().filter(|t| matches!(t.status, Status::Pending | Status::Running | Status::Delivered | Status::Landing)).collect(),
        &|t: &Task| t.note.clone(),
    );
    out.push_str(crate::idioma::tr("\n## Objetivos\n\n", "\n## Goals\n\n"));
    for (k, o) in n.objectives.iter().enumerate() {
        let mark = if k < n.planned { crate::idioma::tr("repartido", "handed out") } else { crate::idioma::tr("no se llegó a empezar", "never started") };
        out.push_str(&format!("{}. {o} ({mark})\n", k + 1));
    }
    out
}

/// Appends to the shared memory the lines an agent added to its own copy.
fn merge_memory(project: &Path, wt: &Path) {
    let Ok(mine) = fs::read_to_string(wt.join(".colmena/memory.md")) else { return };
    let shared_path = memory_path(project);
    let shared = fs::read_to_string(&shared_path).unwrap_or_default();
    let known: std::collections::HashSet<&str> = shared.lines().map(str::trim).collect();
    let new: Vec<&str> = mine
        .lines()
        .filter(|l| !l.trim().is_empty() && !known.contains(l.trim()))
        .collect();
    if new.is_empty() {
        return;
    }
    let sep = if shared.ends_with('\n') || shared.is_empty() { "" } else { "\n" };
    let _ = fs::write(&shared_path, format!("{shared}{sep}{}\n", new.join("\n")));
}

fn self_events(i: &Inner, id: &str) -> PathBuf {
    i.project.as_deref().map(|p| run_dir(p).join(format!("{id}.events"))).unwrap_or_default()
}

pub fn last_project_file(app: &AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    let dir = app.path().app_config_dir().ok()?;
    fs::create_dir_all(&dir).ok()?;
    Some(dir.join("last_project"))
}

/// Git refused to merge because it would overwrite files of the working copy.
fn blocked_by_local_files(err: &anyhow::Error) -> bool {
    let err = format!("{err:#}");
    err.contains("would be overwritten") || err.contains("sobrescrit")
}

/// A merge stopped on conflicts only in files the project ignores (build caches that were
/// committed by mistake and later untracked): drop them from git and finish the merge.
fn resolve_ignored_conflicts(project: &Path, msg: &str) -> Result<()> {
    let list = git(project, &["diff", "--name-only", "--diff-filter=U"])?;
    let files: Vec<&str> = list.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    if files.is_empty() {
        crate::bail_txt!("sin conflictos que resolver", "no conflicts to resolve");
    }
    for f in &files {
        let ignored = Command::new("git")
            .args(["check-ignore", "-q", "--no-index", "--", f])
            .current_dir(project)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !ignored {
            crate::bail_txt!("conflicto real en {f}", "real conflict in {f}");
        }
    }
    let mut args = vec!["rm", "-q", "--cached", "--ignore-unmatch", "--"];
    args.extend(files.iter().copied());
    git(project, &args)?;
    git(project, &["commit", "-q", "--no-verify", "--no-edit", "-m", msg])?;
    Ok(())
}

/// Installed dependencies git does not track. Worktrees start without them, so agents
/// could not build or read the libraries' types: each worktree links the project's.
const SHARED_DIRS: &[&str] = &["node_modules", ".venv"];

fn link_shared_dirs(project: &Path, wt: &Path) {
    for d in SHARED_DIRS {
        let src = project.join(d);
        let dst = wt.join(d);
        if src.is_dir() && fs::symlink_metadata(&dst).is_err() {
            if let Err(err) = std::os::unix::fs::symlink(&src, &dst) {
                eprintln!("colmena: no se pudo enlazar {d} en {}: {err}", wt.display());
            }
        }
    }
}

#[derive(serde::Deserialize)]
struct PlannedTask {
    #[serde(default)]
    id: String,
    title: String,
    #[serde(default)]
    prompt: String,
    #[serde(default)]
    files: Vec<String>,
    #[serde(default)]
    deps: Vec<String>,
    #[serde(default)]
    difficulty: String,
}

/// A desktop notification, if notify-send is there.
fn notify(title: &str, body: &str) {
    let _ = Command::new("notify-send").args(["-a", "Colmena", title, body]).spawn();
}

fn short(s: &str, n: usize) -> String {
    let s = s.trim().lines().next().unwrap_or("");
    if s.chars().count() <= n {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(n).collect::<String>())
    }
}

fn final_review_prompt(objective: &str, titles: &str, check: &str) -> String {
    let check = if check.trim().is_empty() {
        "la compilación y los tests que tenga el proyecto".to_string()
    } else {
        format!("la comprobación del proyecto ({check}) y los tests que haya")
    };
    format!(
        "Eres el revisor final. Varios agentes distintos han hecho por separado, cada uno en su rama, las tareas de este objetivo, \
y ya está todo integrado en tu copia:\n\nOBJETIVO: {objective}\n\nTareas:\n{titles}\n\n\
Revisa el proyecto entero y corrige los errores que encuentres:\n\
1. Ejecuta {check} y arregla lo que falle.\n\
2. Busca fallos de integración entre las partes: contratos, tipos, imports, nombres de canales o eventos, rutas de archivos, \
cosas que una parte llama y otra no implementa.\n\
3. Busca bugs claros, stubs o TODO que se quedaron sin hacer y partes del objetivo que falten.\n\
3b. Si es un juego de Godot, MÍRALO: ejecuta `colmena-captura` (lo arranca sin ventana), abre las capturas que imprime y \
lee los errores. Comprueba que se ve lo que pide el objetivo (que no salga vacío, negro, sin el mundo, con la cámara mal o \
con la interfaz rota) y corrígelo; vuelve a capturar para confirmarlo.\n\
3c. Assets que falten: si el juego intenta cargar imágenes o modelos que no existen (se queda en respaldos dibujados con \
código), o alguien dejó una guía o lista de prompts para que el usuario los genere, genéralos tú con `colmena-asset` \
(si está disponible) en sus rutas exactas y comprueba que el juego los carga.\n\
4. Colmena instala el proyecto al terminar ejecutando ./instalar.sh. Si el proyecto es algo que se usa (una app, \
una herramienta de terminal, una web local), asegúrate de que en la raíz hay un instalar.sh que lo compila y lo deja \
instalado para este usuario, sin sudo y sin preguntar nada, y que se puede ejecutar varias veces: por ejemplo, para \
una app de escritorio, el ejecutable en ~/.local/bin y su lanzador .desktop con icono en ~/.local/share/applications. \
Si ya existe, compruébalo y corrígelo. Si instalar.sh decide no instalar ahora (por ejemplo porque la app está \
abierta), debe salir con el código 75, no con 0: Colmena lo trata como aplazado y lo reintenta solo. Si el proyecto no es algo que se instale (una librería), no lo crees.\n\
5. Al final, deja el trabajo ORGANIZADO en la pizarra del usuario (la pestaña Pizarra de Colmena) con `colmena-pizarra`: \
lee `colmena-pizarra --help`, escribe un JSON y ejecuta `colmena-pizarra montar archivo.json` (el JSON fuera del proyecto, \
por ejemplo en /tmp, para no meterlo en el commit). Un tablero nuevo, «Resumen: <objetivo en pocas palabras>», con: un \
resumen corto; columnas como «Qué hay ahora» (una nota por parte, con lo importante), «Cómo se ve» (las capturas, \
`{{\"tipo\": \"capturas\"}}`, si es un juego), «Assets» (los de la galería que se usaron, por su ruta), «Cómo está hecho» \
(las piezas principales unidas con líneas con texto: quién usa a quién), «Problemas conocidos» y «Siguiente hito \
propuesto» (una tarjeta de tareas con 4-8 pasos concretos para seguir, pensados a partir de lo que pide el proyecto y de \
lo que falta). Escribe para el usuario, en español, claro y breve; nada de volcar código.\n\
No reescribas lo que funciona ni cambies el estilo: solo corrige errores. No preguntes, decide tú. \
Al terminar, haz commit de las correcciones en esta rama, con un mensaje que resuma qué arreglaste. \
Si no encuentras nada que corregir, no cambies nada y termina."
    )
}

/// Maps whatever the planner wrote to "easy", "medium" or "hard" ("" if unknown).
/// How to open a project to try it: the setting, or what the project looks like.
fn play_command(project: &Path, s: &Settings) -> Option<String> {
    if !s.play_cmd.trim().is_empty() {
        return Some(s.play_cmd.trim().to_string());
    }
    if project.join("project.godot").exists() {
        return Some("godot --path .".into());
    }
    if project.join("jugar.sh").exists() {
        return Some("./jugar.sh".into());
    }
    None
}

/// UserPromptSubmit hook of the chat: marks it busy and prints (then empties) the pending news,
/// which Claude Code adds to the message as context.
fn news_hook(events: &Path, news: &Path) -> String {
    format!(
        "printf 'busy\\n' >> '{ev}'; f='{news}'; if [ -s \"$f\" ]; then mv \"$f\" \"$f.leyendo\"; \
echo 'Novedades de Colmena (el equipo) desde el último mensaje:'; cat \"$f.leyendo\"; rm -f \"$f.leyendo\"; fi; true",
        ev = events.display(),
        news = news.display(),
    )
}

/// Instructions for the always-open orchestrator chat.
fn chat_prompt() -> String {
    "Eres el ORQUESTADOR de Colmena para este proyecto, en una conversación permanente con el usuario (habla español). \
Trabajas en la copia principal del proyecto (su rama principal) mientras otros agentes trabajan en paralelo, cada uno en su \
rama y su git worktree dentro de .colmena/worktrees/ (no toques esas carpetas).\n\n\
Cómo repartir el trabajo:\n\
- Cambios PEQUEÑOS y concretos (un ajuste, un valor, un texto, un bug localizado, una pregunta sobre el código): hazlos tú \
directamente aquí. En cuanto termines, haz commit SOLO de los archivos que cambiaste (git add <archivos> && git commit -m \
\"...\" en español). Nunca dejes cambios sin commit: Colmena no puede integrar las entregas del equipo mientras la copia \
principal tenga cambios pendientes, y mientras respondes un mensaje espera a que termines.\n\
- Trabajo GRANDE (una funcionalidad nueva, varias partes, muchos archivos, algo que tarda): no lo hagas tú; mándalo al \
equipo escribiendo un archivo JSON nuevo en .colmena/inbox/ (por ejemplo .colmena/inbox/<algo-unico>.json). Colmena lo \
recoge en un segundo. Dos formas:\n\
  {\"objetivo\": \"descripción completa y concreta\"}  → el planificador lo divide en tareas para varios agentes.\n\
  {\"tarea\": {\"titulo\": \"...\", \"instrucciones\": \"prompt completo y autosuficiente\", \"archivos\": [\"ruta/\"], \"agente\": \"claude|opencode|kilo|local\"}}  → una sola tarea (agente opcional).\n\
  Los agentes no ven esta conversación: escribe instrucciones que se entiendan solas. Si dudas entre hacerlo tú o \
repartirlo, pregunta al usuario.\n\n\
Para saber cómo va el equipo lee .colmena/board.json (tareas, estado, notas) y el log en .colmena/run/<id>.log. La memoria \
compartida del equipo está en .colmena/memory.md: léela y apunta ahí las decisiones y convenciones importantes.\n\
Antes de cada mensaje Colmena puede añadir «Novedades de Colmena»: lo que pasó en el equipo (integraciones, fallos, \
objetivos terminados). Úsalas para responder con el estado real. Cuando el mensaje sea «Colmena: hay novedades importantes…», \
lo envía Colmena por el usuario: resume en pocas líneas qué terminó o falló, y propone el siguiente paso (reintentar, \
arreglarlo tú si es pequeño, un objetivo nuevo…) sin empezar trabajo grande hasta que el usuario lo apruebe.\n\
Pizarra: el usuario organiza ideas en la pestaña Pizarra de Colmena. Con `colmena-pizarra leer` ves lo que tiene \
(úsalo cuando hable de sus ideas, notas o planes), y con `colmena-pizarra montar archivo.json` le montas un tablero \
(esquemas, resúmenes, propuestas, comparativas…) con notas, tareas, columnas, imágenes, capturas, assets y modelos 3D unidos \
con líneas; `colmena-pizarra --help` explica el JSON. Cuando pida un esquema, un resumen o que le organices algo, hazlo \
ahí. Si te pasa notas de la pizarra para repartirlas, conviértelas en un objetivo o en tareas del inbox.\n\
No hagas push, ni pull requests, ni tags, ni despliegues. No modifiques .colmena/board.json a mano."
        .to_string()
}

fn normalize_difficulty(d: &str) -> &'static str {
    match d.trim().to_lowercase().as_str() {
        "easy" | "facil" | "fácil" | "baja" | "low" | "simple" => "easy",
        "medium" | "media" | "medio" | "normal" | "moderate" => "medium",
        "hard" | "dificil" | "difícil" | "alta" | "high" | "complex" => "hard",
        _ => "",
    }
}

#[derive(serde::Deserialize)]
struct Plan {
    tasks: Vec<PlannedTask>,
}

fn run_planner(project: &Path, objective: &str, agent: &str, settings: &Settings, max: usize) -> Result<Vec<PlannedTask>> {
    let memory = fs::read_to_string(memory_path(project)).unwrap_or_default();
    let assets = crate::assets::planner_rule();
    let idioma = crate::idioma::prompt_hint();
    let prompt = format!(
        "Eres el orquestador de un equipo de agentes de programación que trabajan en paralelo, cada uno en su propia \
rama git y su propia copia del repositorio. Explora el repositorio lo justo para entenderlo (no modifiques nada) y \
divide el objetivo en entre 1 y {max} tareas concretas.\n\n\
OBJETIVO: {objective}\n\n\
Memoria compartida del equipo:\n{memory}\n\n\
Reglas para las tareas:\n\
- Cada tarea la hace un agente solo, sin hablar con los demás: el campo prompt debe ser autosuficiente y detallado.\n\
- Indica en files las rutas (relativas a la raíz) que tocará cada tarea. Dos tareas que tocan el mismo archivo no \
pueden ir a la vez: júntalas o haz que una dependa de la otra.\n\
- No pongas en files .colmena/ (la memoria la fusiona Colmena) ni docs/: no bloquean. Si varias tareas dejan \
capturas o documentos, que cada una use su propio archivo o subcarpeta (p. ej. docs/<hito>/capturas/<tarea>/).\n\
- Usa deps (ids de otras tareas) solo cuando una tarea necesite el resultado de otra.\n\
- Prefiere tareas que se puedan hacer en paralelo.\n\
- Pon a cada tarea una dificultad, porque decide qué agente la hace: \
\"easy\" para cambios mecánicos y bien acotados (tests, documentación, textos, traducciones, renombrar, retoques de estilo); \
\"medium\" para trabajo concreto pero con algo de lógica (un componente, un endpoint, adaptar algo que ya existe); \
\"hard\" para lo que exige criterio (arquitectura, bugs difíciles, cambios en muchos archivos, seguridad, concurrencia, \
o cualquier cosa ambigua). Si dudas, sube un nivel.\n\
{assets}\n{idioma}\
Responde SOLO con JSON, sin texto alrededor, con esta forma:\n\
{{\"tasks\":[{{\"id\":\"t1\",\"title\":\"título corto\",\"prompt\":\"instrucciones detalladas\",\"files\":[\"src/a.ts\"],\"deps\":[],\"difficulty\":\"medium\"}}]}}"
    );
    let output = match crate::agents::run_cmd(agent, settings, false) {
        Some(cmd) => Command::new(cmd.prog)
            .args(&cmd.args)
            .arg(&prompt)
            .envs(cmd.env)
            .current_dir(project)
            .stdin(Stdio::null())
            .output()
            .with_context(|| crate::txt!("no se pudo lanzar {}", "could not start {}", cmd.prog))?,
        None => {
            let mut child = Command::new("claude")
                .args(["-p", "--output-format", "text", "--allowedTools", "Read,Glob,Grep,LS"])
                .current_dir(project)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .context(crate::idioma::tr("no se pudo lanzar claude", "could not start claude"))?;
            child.stdin.take().unwrap().write_all(prompt.as_bytes())?;
            child.wait_with_output()?
        }
    };
    let text = strip_ansi(&String::from_utf8_lossy(&output.stdout));
    if !output.status.success() && text.trim().is_empty() {
        bail!("{}", tail(String::from_utf8_lossy(&output.stderr).trim(), 600));
    }
    // The answer is the last {"tasks": ...} object; earlier output may hold other braces.
    let plan: Plan = text
        .rmatch_indices("\"tasks\"")
        .filter_map(|(at, _)| text[..at].rfind('{'))
        .find_map(|start| {
            serde_json::Deserializer::from_str(&text[start..]).into_iter::<Plan>().next()?.ok()
        })
        .ok_or_else(|| crate::anyhow_txt!("la respuesta no contiene un plan válido: {}", "the answer does not contain a valid plan: {}", tail(&text, 400)))?;
    if plan.tasks.is_empty() {
        crate::bail_txt!("el plan no tiene tareas", "the plan has no tasks");
    }
    Ok(plan.tasks)
}

#[derive(serde::Deserialize)]
pub struct AssetJob {
    pub prompt: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub tag: Option<String>,
}

/// The agent with the fewest open tasks (the first one listed on a tie).
fn pick_least_loaded(agents: &[&String], load: &HashMap<String, usize>) -> Option<String> {
    agents.iter().min_by_key(|a| load.get(a.as_str()).copied().unwrap_or(0)).map(|a| a.to_string())
}

/// What the balance-testing agent has to do.
fn balance_prompt(godot: bool, when: &str) -> String {
    let run = if godot {
        "sin ventana con `godot --headless --path . -s tests/bot/bot_balance.gd` (antes `godot --headless --path . --import` si \
hace falta)"
    } else {
        "sin ventana, desde la terminal"
    };
    format!(
        "Prueba de balance automática del juego. Eres un probador: tu trabajo es MEDIR cómo progresa una partida, no cambiar el \
juego.\n\
1. Lee el diseño (DISENO.md o similar), .colmena/memory.md y el código de la simulación (economía, recetas, costes, mejoras, \
desbloqueos, progreso offline) para entender cómo se juega.\n\
2. Escribe un bot en tests/bot/ (si ya existe, mejóralo) que juegue SOLO, {run}, usando la simulación REAL del juego (sus \
clases y datos, no una copia de las fórmulas) y acelerando el tiempo. Que juegue como una persona razonable: construye lo que \
le hace progresar, mejora cuando le compensa, conecta la logística, y no hace trampas. Simula al menos el equivalente a 2 \
horas de juego (más si va rápido) y también una vuelta tras unas horas offline si el juego lo tiene.\n\
3. Que imprima una línea por cada minuto simulado (recursos, producción por segundo, edificios, población, dinero) y los \
hitos (primera vez que construye o desbloquea algo, con el minuto).\n\
4. Ejecútalo y analiza los datos: atascos (minutos sin nada útil que comprar), recursos que se acumulan sin uso, recursos que \
siempre faltan, costes que crecen demasiado rápido o demasiado despacio, cuánto se tarda en cada hito, si el offline da \
demasiado o muy poco, y cualquier bug (números negativos, NaN, errores, cosas imposibles). Si cambias la estrategia del bot \
para descartar que el atasco sea culpa suya, dilo.\n\
5. NO toques los valores ni el código del juego: solo el bot (haz commit de tests/bot/ al terminar).\n\
6. Deja el informe en la pizarra del usuario con `colmena-pizarra montar` (lee `colmena-pizarra --help`; el JSON en /tmp): \
tablero «Balance {when}» con un resumen de 3-4 líneas; columnas «Cómo fue la partida» (minuto de cada hito), «Problemas» \
(una nota por problema, con los datos que lo demuestran) y «Propuestas» (una tarjeta de tareas con cambios concretos, con \
valores: «coste de X de 50 a 35»), ordenadas por importancia. Escribe para el usuario, en español, claro y sin código. \
Termina con un resumen corto de lo mismo."
    )
}

/// The text of a desktop notification: the news, at most four lines.
fn desktop_body(news: &[String]) -> String {
    let mut lines: Vec<String> = news.iter().take(4).map(|n| n.chars().take(160).collect()).collect();
    if news.len() > 4 {
        lines.push(crate::txt!("…y {} novedades más", "…and {} more", news.len() - 4));
    }
    lines.join("\n")
}

#[cfg(test)]
mod routing_tests {
    use super::*;

    #[test]
    fn shared_paths_do_not_lock() {
        let v = |x: &[&str]| x.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(!overlaps(&v(&["a.gd", ".colmena/memory.md", "docs/h7/capturas/"]), &v(&["b.gd", ".colmena/memory.md", "docs/h7/capturas/"])));
        assert!(overlaps(&v(&["scripts/ui/", ".colmena/memory.md"]), &v(&["scripts/ui/hud.gd"])));
    }

    #[test]
    fn balance_prompt_runs_the_game_headless_and_reports() {
        let p = super::balance_prompt(true, "16/12 20:00");
        assert!(p.contains("godot --headless --path . -s tests/bot/bot_balance.gd"));
        assert!(p.contains("Balance 16/12 20:00") && p.contains("colmena-pizarra montar") && p.contains("NO toques"));
        assert!(!super::balance_prompt(false, "x").contains("godot"));
    }

    #[test]
    fn several_agents_share_a_difficulty() {
        let mut s = crate::model::Settings::default();
        s.agent_hard = "claude, codex,claude".into();
        assert_eq!(s.agents_for("hard"), vec!["claude".to_string(), "codex".to_string()]);
        assert_eq!(s.agent_for("hard").as_deref(), Some("claude"));
        let (c, x) = ("claude".to_string(), "codex".to_string());
        let mut load = std::collections::HashMap::new();
        let mut picks = vec![];
        for _ in 0..4 {
            let p = super::pick_least_loaded(&[&c, &x], &load).unwrap();
            *load.entry(p.clone()).or_insert(0) += 1;
            picks.push(p);
        }
        assert_eq!(picks, ["claude", "codex", "claude", "codex"]);
        load.insert("claude".into(), 5);
        assert_eq!(super::pick_least_loaded(&[&c, &x], &load).as_deref(), Some("codex"));
    }

    #[test]
    fn desktop_body_keeps_it_short() {
        let news: Vec<String> = (1..=6).map(|n| format!("novedad {n}")).collect();
        let body = super::desktop_body(&news);
        assert_eq!(body.lines().count(), 5);
        assert!(body.ends_with("…y 2 novedades más"));
        assert_eq!(super::desktop_body(&["x".repeat(500)]).chars().count(), 160);
    }

    #[test]
    fn play_command_detects_godot() {
        let dir = std::env::temp_dir().join(format!("colmena-play-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let mut s = Settings::default();
        assert_eq!(play_command(&dir, &s), None);
        fs::write(dir.join("project.godot"), "").unwrap();
        assert_eq!(play_command(&dir, &s).as_deref(), Some("godot --path ."));
        s.play_cmd = "  ./mi-juego  ".into();
        assert_eq!(play_command(&dir, &s).as_deref(), Some("./mi-juego"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn news_hook_prints_and_empties_the_news() {
        let dir = std::env::temp_dir().join(format!("colmena-news-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (ev, news) = (dir.join("ev"), dir.join("nov"));
        let run = || Command::new("sh").args(["-c", &news_hook(&ev, &news)]).output().unwrap();
        let out = run();
        assert!(out.status.success());
        assert!(out.stdout.is_empty(), "no news, no output");
        fs::write(&news, "- 19:00 Integrada la tarea t3\n").unwrap();
        let out = String::from_utf8(run().stdout).unwrap();
        assert!(out.starts_with("Novedades de Colmena"));
        assert!(out.contains("Integrada la tarea t3"));
        assert!(!news.exists());
        assert_eq!(fs::read_to_string(&ev).unwrap(), "busy\nbusy\n");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn chat_prompt_explains_the_inbox() {
        let p = chat_prompt();
        assert!(p.contains(".colmena/inbox/"));
        assert!(p.contains(r#"{"objetivo": "#));
        assert!(p.contains(r#""archivos": ["ruta/"], "agente": "claude|opencode|kilo|local"}}"#));
        assert!(!p.contains('\\'));
    }

    #[test]
    fn difficulty_is_normalized() {
        assert_eq!(normalize_difficulty("Easy"), "easy");
        assert_eq!(normalize_difficulty(" difícil "), "hard");
        assert_eq!(normalize_difficulty("media"), "medium");
        assert_eq!(normalize_difficulty("¿?"), "");
    }

    #[test]
    fn settings_route_by_difficulty() {
        let mut s = Settings::default();
        assert_eq!(s.agent_for("easy").as_deref(), Some("opencode"));
        assert_eq!(s.agent_for("medium").as_deref(), Some("opencode"));
        assert_eq!(s.agent_for("hard").as_deref(), Some("claude"));
        assert_eq!(s.agent_for(""), None);
        s.auto_assign = false;
        assert_eq!(s.agent_for("hard"), None);
    }

    #[test]
    fn final_review_prompt_names_the_check() {
        let p = final_review_prompt("Hacer un navegador", "- A\n- B", "npm run check");
        assert!(p.contains("npm run check") && p.contains("- B") && p.contains("Hacer un navegador"));
        assert!(final_review_prompt("x", "", "").contains("compilación y los tests"));
        assert!(p.contains(r#"{"tipo": "capturas"}"#) && p.contains("colmena-pizarra montar"));
        assert_eq!(short("abcdef", 3), "abc…");
        assert_eq!(short("línea uno\nlínea dos", 60), "línea uno");
    }

    #[test]
    fn old_boards_get_routing_defaults() {
        let b: Board = serde_json::from_str(
            r#"{"settings":{"max_agents":2,"default_agent":"claude","check_cmd":"","permission_mode":"default","max_attempts":3},
                "tasks":[{"id":"t1","title":"x","prompt":"x","agent":"claude","status":"pending"}]}"#,
        )
        .unwrap();
        assert!(b.settings.auto_assign);
        assert_eq!(b.tasks[0].difficulty, "");
        assert!(!b.tasks[0].handoff);
        assert!(!b.tasks[0].final_review);
        assert!(b.settings.final_review);
    }
}
