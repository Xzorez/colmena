use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    /// Waiting for its dependencies or for a free slot.
    Pending,
    /// An agent is working on it.
    Running,
    /// The agent stopped and needs the user.
    Waiting,
    /// Delivered, but touches something delicate: waits for the user's review.
    Review,
    /// Work committed on its branch, queued to land.
    Delivered,
    /// Being merged and checked right now.
    Landing,
    /// Merged into the main branch and checked.
    Landed,
    Failed,
    Cancelled,
}

impl Status {
    /// States in which a task holds its files.
    pub fn holds_files(self) -> bool {
        matches!(
            self,
            Status::Running | Status::Waiting | Status::Review | Status::Delivered | Status::Landing
        )
    }
    pub fn active(self) -> bool {
        matches!(self, Status::Running | Status::Waiting)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Task {
    pub id: String,
    pub title: String,
    pub prompt: String,
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub deps: Vec<String>,
    pub agent: String,
    pub status: Status,
    #[serde(default)]
    pub attempts: u32,
    #[serde(default)]
    pub base: Option<String>,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub delivered_at: u64,
    /// Tokens and API-equivalent cost, from the agent's own records.
    #[serde(default)]
    pub usage: crate::usage::Usage,
    /// Time the agent spent working (not waiting for the user), in ms.
    #[serde(default)]
    pub active_ms: u64,
    /// Why the delivery needs a review.
    #[serde(default)]
    pub review_reason: String,
    /// Created by a night shift.
    #[serde(default)]
    pub night: bool,
    /// "easy", "medium" or "hard", as the orchestrator judged it. Empty for loose tasks.
    #[serde(default)]
    pub difficulty: String,
    /// The agent was changed after another one had started: the next run starts a new
    /// conversation on the work already in the branch instead of continuing the old one.
    #[serde(default)]
    pub handoff: bool,
    /// Claude's review of a whole objective once all its tasks are in.
    #[serde(default)]
    pub final_review: bool,
}

impl Task {
    pub fn branch(&self) -> String {
        format!("colmena/{}", self.id)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Settings {
    pub max_agents: usize,
    pub default_agent: String,
    /// Shell command run in the project after each merge. Empty: no check.
    pub check_cmd: String,
    /// Unused: Claude Code workers always run in "auto" mode. Kept so old boards still load.
    #[serde(default)]
    pub permission_mode: String,
    /// OpenCode model (provider/model). Empty: OpenCode's default.
    #[serde(default)]
    pub opencode_model: String,
    /// Kilo model (provider/model). Empty: Kilo's default.
    #[serde(default)]
    pub kilo_model: String,
    /// Codex model. Empty: the one in ~/.codex/config.toml.
    #[serde(default)]
    pub codex_model: String,
    /// Ollama model for the "local" agent.
    #[serde(default = "default_ollama_model")]
    pub ollama_model: String,
    pub max_attempts: u32,
    /// Unused since 0.8.0: deliveries never wait for the user. Kept so old boards still load.
    #[serde(default = "default_review_mode")]
    pub review_mode: String,
    /// Unused since 0.8.0.
    #[serde(default = "default_review_lines")]
    pub review_max_lines: u32,
    /// Give each planned task the agent its difficulty calls for, instead of the planner's.
    #[serde(default = "yes")]
    pub auto_assign: bool,
    #[serde(default = "default_agent_easy")]
    pub agent_easy: String,
    #[serde(default = "default_agent_medium")]
    pub agent_medium: String,
    #[serde(default = "default_agent_hard")]
    pub agent_hard: String,
    /// When an objective's tasks are all integrated, Claude reviews the result and fixes errors.
    #[serde(default = "yes")]
    pub final_review: bool,
    /// When every task is integrated, install the result (build it and leave it ready to use).
    #[serde(default = "yes")]
    pub auto_install: bool,
    /// Shell command that installs the project. Empty: ./instalar.sh, if the project has one.
    #[serde(default)]
    pub install_cmd: String,
    /// Shell command that opens the project to try it. Empty: detected (Godot: godot --path .).
    #[serde(default)]
    pub play_cmd: String,
    /// The orchestrator chat tells the user about finished objectives and failures on its own.
    #[serde(default = "yes")]
    pub chat_alerts: bool,
    /// Desktop notifications for important news while Colmena is not the focused window.
    #[serde(default = "yes")]
    pub desktop_alerts: bool,
    /// Show Colmena as your activity in Discord.
    #[serde(default = "yes")]
    pub discord: bool,
    /// Also tell Discord the name of this project.
    #[serde(default)]
    pub discord_project: bool,
}

impl Settings {
    /// The agent for a difficulty, or None when automatic assignment is off or the difficulty is unknown.
    #[cfg(test)]
    pub fn agent_for(&self, difficulty: &str) -> Option<String> {
        self.agents_for(difficulty).into_iter().next()
    }

    /// The agents chosen for a difficulty: one, or several ("claude,codex") to share its tasks.
    pub fn agents_for(&self, difficulty: &str) -> Vec<String> {
        if !self.auto_assign {
            return vec![];
        }
        let a = match difficulty {
            "easy" => &self.agent_easy,
            "medium" => &self.agent_medium,
            "hard" => &self.agent_hard,
            _ => return vec![],
        };
        let mut out: Vec<String> = vec![];
        for x in a.split(',').map(str::trim).filter(|x| !x.is_empty()) {
            if !out.iter().any(|o| o == x) {
                out.push(x.to_string());
            }
        }
        out
    }
}

fn yes() -> bool {
    true
}
fn default_agent_easy() -> String {
    "opencode".into()
}
fn default_agent_medium() -> String {
    "opencode".into()
}
fn default_agent_hard() -> String {
    "claude".into()
}

fn default_review_mode() -> String {
    "risky".into()
}
fn default_review_lines() -> u32 {
    400
}

fn default_ollama_model() -> String {
    "gpt-oss-colmena:20b".into()
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            max_agents: 4,
            default_agent: "claude".into(),
            check_cmd: String::new(),
            permission_mode: "auto".into(),
            opencode_model: String::new(),
            codex_model: String::new(),
            kilo_model: String::new(),
            ollama_model: default_ollama_model(),
            max_attempts: 3,
            review_mode: default_review_mode(),
            review_max_lines: default_review_lines(),
            auto_assign: true,
            agent_easy: default_agent_easy(),
            agent_medium: default_agent_medium(),
            agent_hard: default_agent_hard(),
            final_review: true,
            auto_install: true,
            install_cmd: String::new(),
            play_cmd: String::new(),
            chat_alerts: true,
            desktop_alerts: true,
            discord: true,
            discord_project: false,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Board {
    #[serde(default)]
    pub tasks: Vec<Task>,
    #[serde(default)]
    pub settings: Settings,
    #[serde(default)]
    pub next_id: u64,
    /// While true no new task starts (the night shift ended, or you paused).
    #[serde(default)]
    pub paused: bool,
    #[serde(default)]
    pub night: Option<Night>,
    /// Path of a morning report not read yet.
    #[serde(default)]
    pub unread_report: Option<String>,
    /// Agents out of quota or credits, until when (unix seconds): their tasks go to Claude meanwhile.
    #[serde(default)]
    pub agent_out: std::collections::HashMap<String, u64>,
    /// Commit last installed, so the same result is not installed twice.
    #[serde(default)]
    pub installed_head: String,
    /// Claude Code session of the always-open orchestrator chat, resumed on every open.
    #[serde(default)]
    pub chat_session: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Night {
    pub objectives: Vec<String>,
    pub agent: String,
    /// Unix time at which the night ends.
    pub until: u64,
    /// 0: no limit.
    pub max_tasks: u32,
    /// USD, API-equivalent. 0: no limit.
    pub max_cost: f64,
    pub started_at: u64,
    /// Cost of the board when the night started.
    pub start_cost: f64,
    /// Objectives already handed to the orchestrator.
    pub planned: usize,
    pub tasks: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct Need {
    pub id: String,
    pub task_id: Option<String>,
    pub kind: String,
    pub message: String,
    pub at: u64,
}

#[derive(Serialize, Clone, Debug)]
pub struct LogLine {
    pub at: u64,
    pub text: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct Snapshot {
    pub project: Option<String>,
    pub branch: Option<String>,
    pub board: Board,
    pub needs: Vec<Need>,
    pub planning: bool,
    pub landing: Option<String>,
    pub live: Vec<String>,
    pub log: Vec<LogLine>,
    /// The orchestrator chat is working on a message (between prompt and stop).
    pub chat_busy: bool,
    /// The command the "Jugar" button would run, or None if Colmena cannot tell how.
    pub play_cmd: Option<String>,
    /// The game opened with "Jugar" is still running.
    pub playing: bool,
    /// Assets being generated from the gallery right now.
    pub assets_running: u32,
}
