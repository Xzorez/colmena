mod agents;
mod assets;
mod discord;
mod engine;
mod git;
mod idioma;
mod model;
mod theme;
mod usage;

use engine::Engine;
use model::{Settings, Snapshot};
use std::sync::Arc;
use tauri::{Manager, State};

type Eng<'a> = State<'a, Arc<Engine>>;

fn err(e: anyhow::Error) -> String {
    format!("{e:#}")
}

#[tauri::command]
async fn agents_status() -> Vec<agents::AgentInfo> {
    agents::status()
}

#[tauri::command]
async fn system_check() -> Vec<agents::AgentInfo> {
    agents::system_check()
}

#[tauri::command]
async fn ollama_models() -> Vec<String> {
    agents::ollama_models()
}

#[tauri::command]
fn system_theme() -> theme::SystemTheme {
    theme::read()
}

#[tauri::command]
async fn task_diff(engine: Eng<'_>, id: String) -> Result<String, String> {
    engine.task_diff(&id).map_err(err)
}

#[tauri::command]
fn approve_review(engine: Eng, id: String) {
    engine.approve_review(&id)
}

#[tauri::command]
fn reject_review(engine: Eng, id: String, comment: String) {
    engine.reject_review(&id, &comment)
}

#[tauri::command]
fn set_paused(engine: Eng, paused: bool) {
    engine.set_paused(paused)
}

#[tauri::command]
fn night_start(
    engine: Eng,
    objectives: Vec<String>,
    agent: String,
    until: String,
    max_tasks: u32,
    max_cost: f64,
) -> Result<(), String> {
    engine.night_start(objectives, agent, &until, max_tasks, max_cost).map_err(err)
}

#[tauri::command]
fn night_stop(engine: Eng) {
    engine.night_stop()
}

#[tauri::command]
fn reports(engine: Eng) -> Vec<String> {
    engine.reports()
}

#[tauri::command]
fn read_report(engine: Eng, path: String) -> Result<String, String> {
    engine.read_report(&path).map_err(err)
}

#[tauri::command]
fn snapshot(engine: Eng) -> Snapshot {
    engine.snapshot()
}

#[tauri::command]
fn open_project(engine: Eng, path: String) -> Result<Snapshot, String> {
    engine.open_project(&path).map_err(err)
}

#[tauri::command]
fn project_state(path: String) -> &'static str {
    git::project_state(std::path::Path::new(&path))
}

#[tauri::command]
fn prepare_project(path: String) -> Result<(), String> {
    git::prepare_project(std::path::Path::new(&path)).map_err(err)
}

#[tauri::command]
fn language() -> &'static str {
    if idioma::english() { "en" } else { "es" }
}

#[tauri::command]
fn set_language(app: tauri::AppHandle, language: String) -> Result<(), String> {
    idioma::save(&app, &language).map_err(err)
}

#[tauri::command]
fn last_project(app: tauri::AppHandle) -> Option<String> {
    let f = engine::last_project_file(&app)?;
    std::fs::read_to_string(f).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

#[tauri::command]
fn plan(engine: Eng, objective: String, agent: Option<String>) -> Result<(), String> {
    engine.plan(objective, agent).map_err(err)
}

#[tauri::command]
fn add_task(
    engine: Eng,
    title: String,
    prompt: String,
    files: Vec<String>,
    deps: Vec<String>,
    agent: Option<String>,
) -> Result<String, String> {
    engine.add_task(title, prompt, files, deps, agent).map_err(err)
}

#[tauri::command]
fn install_now(engine: Eng) -> Result<(), String> {
    engine.install_now().map_err(err)
}

#[tauri::command]
fn set_task_agent(engine: Eng, id: String, agent: String) -> Result<(), String> {
    engine.set_task_agent(&id, agent).map_err(err)
}

#[tauri::command]
fn update_settings(engine: Eng, settings: Settings) {
    engine.update_settings(settings)
}

#[tauri::command]
fn cancel_task(engine: Eng, id: String) {
    engine.cancel_task(&id)
}

#[tauri::command]
fn retry_task(engine: Eng, id: String) {
    engine.retry_task(&id)
}

#[tauri::command]
fn remove_task(engine: Eng, id: String) {
    engine.remove_task(&id)
}

#[tauri::command]
fn deliver_task(engine: Eng, id: String) {
    engine.force_deliver(&id)
}

#[tauri::command]
fn dismiss_need(engine: Eng, id: String) {
    engine.dismiss_need(&id)
}

#[tauri::command]
fn pty_write(engine: Eng, id: String, data: String) {
    engine.pty_write(&id, &data)
}

#[tauri::command]
fn pty_resize(engine: Eng, id: String, cols: u16, rows: u16) {
    engine.pty_resize(&id, cols, rows)
}

#[tauri::command]
fn pty_snapshot(engine: Eng, id: String) -> String {
    engine.pty_snapshot(&id)
}

#[tauri::command]
fn assets_list(engine: Eng) -> Result<Vec<serde_json::Value>, String> {
    engine.assets_list().map_err(err)
}

#[tauri::command]
async fn asset_data(engine: Eng<'_>, name: String) -> Result<String, String> {
    engine.asset_data(&name).map_err(err)
}

#[tauri::command]
fn asset_generate(engine: Eng, kind: String, prompt: String, path: String, opts: Vec<String>, tag: Option<String>) -> Result<(), String> {
    engine.asset_generate(&kind, &prompt, &path, opts, tag).map_err(err)
}

#[tauri::command]
fn balance_test(engine: Eng) -> Result<String, String> {
    engine.balance_test().map_err(err)
}

#[tauri::command]
fn asset_batch(engine: Eng, kind: String, jobs: Vec<engine::AssetJob>, opts: Vec<String>) -> Result<(), String> {
    engine.asset_batch(&kind, jobs, opts).map_err(err)
}

#[tauri::command]
fn asset_jobs(engine: Eng) -> Result<Vec<serde_json::Value>, String> {
    engine.asset_jobs().map_err(err)
}

#[tauri::command]
fn asset_style(engine: Eng) -> Result<String, String> {
    engine.asset_style().map_err(err)
}

#[tauri::command]
fn set_asset_style(engine: Eng, text: String) -> Result<(), String> {
    engine.set_asset_style(&text).map_err(err)
}

#[tauri::command]
fn capture(engine: Eng, note: String) -> Result<(), String> {
    engine.capture(&note).map_err(err)
}

#[tauri::command]
fn pizarra_read(engine: Eng) -> Result<String, String> {
    engine.pizarra_read().map_err(err)
}

#[tauri::command]
fn pizarra_write(engine: Eng, json: String) -> Result<(), String> {
    engine.pizarra_write(&json).map_err(err)
}

#[tauri::command]
async fn pizarra_image(engine: Eng<'_>, data: String) -> Result<String, String> {
    engine.pizarra_image(&data).map_err(err)
}

#[tauri::command]
async fn pizarra_file(engine: Eng<'_>, name: String) -> Result<String, String> {
    engine.pizarra_file(&name).map_err(err)
}

#[tauri::command]
fn play(engine: Eng) -> Result<(), String> {
    engine.play().map_err(err)
}

#[tauri::command]
fn stop_play(engine: Eng) {
    engine.stop_play()
}

#[tauri::command]
fn chat_start(engine: Eng, fresh: bool) -> Result<(), String> {
    engine.chat_start(fresh).map_err(err)
}

#[tauri::command]
fn read_memory(engine: Eng) -> Result<String, String> {
    engine.read_memory().map_err(err)
}

#[tauri::command]
fn write_memory(engine: Eng, text: String) -> Result<(), String> {
    engine.write_memory(&text).map_err(err)
}

/// Apps started from the launcher do not get the shell's PATH: add the usual
/// places where agent CLIs live.
fn extend_path() {
    let home = std::env::var("HOME").unwrap_or_default();
    let mut parts: Vec<String> = std::env::var("PATH")
        .unwrap_or_default()
        .split(':')
        .map(String::from)
        .collect();
    for extra in [
        format!("{home}/.local/state/omarchy/agent-accounts/bin"),
        format!("{home}/.local/bin"),
        format!("{home}/.local/share/mise/shims"),
        format!("{home}/.opencode/bin"),
        format!("{home}/.npm-global/bin"),
        format!("{home}/.cargo/bin"),
    ] {
        if !parts.contains(&extra) && std::path::Path::new(&extra).exists() {
            parts.push(extra);
        }
    }
    unsafe { std::env::set_var("PATH", parts.join(":")) };

    // Without a git identity no agent could commit and nothing could land.
    let has_identity = std::process::Command::new("git")
        .args(["config", "--global", "user.email"])
        .output()
        .map(|o| o.status.success() && !o.stdout.trim_ascii().is_empty())
        .unwrap_or(false);
    if !has_identity && std::env::var_os("GIT_AUTHOR_EMAIL").is_none() {
        for (k, v) in [
            ("GIT_AUTHOR_NAME", "Colmena"),
            ("GIT_AUTHOR_EMAIL", "colmena@localhost"),
            ("GIT_COMMITTER_NAME", "Colmena"),
            ("GIT_COMMITTER_EMAIL", "colmena@localhost"),
        ] {
            unsafe { std::env::set_var(k, v) };
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    extend_path();
    assets::install_tool();
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            idioma::load(app.handle());
            let engine = Engine::new(app.handle().clone());
            if let Some(path) = std::env::args().nth(1).filter(|a| !a.starts_with('-')) {
                if let Err(e) = engine.open_project(&path) {
                    eprintln!("colmena: {e:#}");
                }
            }
            discord::watch(engine.clone());
            app.manage(engine);
            theme::watch(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            system_theme,
            agents_status,
            system_check,
            ollama_models,
            snapshot,
            task_diff,
            approve_review,
            reject_review,
            set_paused,
            night_start,
            night_stop,
            reports,
            read_report,
            open_project,
            project_state,
            prepare_project,
            last_project,
            language,
            set_language,
            plan,
            add_task,
            update_settings,
            set_task_agent,
            install_now,
            cancel_task,
            retry_task,
            remove_task,
            deliver_task,
            dismiss_need,
            pty_write,
            pty_resize,
            pty_snapshot,
            chat_start,
            play,
            stop_play,
            assets_list,
            asset_data,
            asset_generate,
            asset_batch,
            balance_test,
            asset_style,
            asset_jobs,
            capture,
            pizarra_read,
            pizarra_write,
            pizarra_image,
            pizarra_file,
            set_asset_style,
            read_memory,
            write_memory
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
