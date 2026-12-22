//! The agents Colmena can run. Claude Code runs interactively (see engine.rs);
//! the rest are OpenCode-family CLIs driven with `<cli> run <message>`.

use crate::model::Settings;
use serde::Serialize;
use std::process::Command;

pub const OLLAMA_URL: &str = "http://localhost:11434";

pub struct RunCmd {
    pub prog: &'static str,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
}

/// OpenCode configuration that adds the local Ollama as a provider.
fn ollama_config(model: &str) -> String {
    serde_json::json!({
        "$schema": "https://opencode.ai/config.json",
        "provider": {
            "ollama": {
                "npm": "@ai-sdk/openai-compatible",
                "name": "Ollama (local)",
                "options": { "baseURL": format!("{OLLAMA_URL}/v1") },
                "models": { model: { "name": model, "tools": true } }
            }
        }
    })
    .to_string()
}

/// The command for an OpenCode-family agent, without the message.
/// None for Claude Code, which Colmena drives differently.
pub fn run_cmd(agent: &str, s: &Settings, resume: bool) -> Option<RunCmd> {
    if agent == "codex" {
        // `codex exec` runs one task and exits. Without sandbox or questions, like the other headless
        // agents: nobody can answer them, and the sandbox would block commits (the worktree's git data
        // lives in the main repository) and the local tools (ComfyUI, gamescope). Each task has its own
        // worktree and Colmena never pushes.
        let mut args = vec![
            "exec".to_string(),
            "--dangerously-bypass-approvals-and-sandbox".into(),
            "--color".into(),
            "never".into(),
        ];
        if !s.codex_model.trim().is_empty() {
            args.push("--model".into());
            args.push(s.codex_model.trim().into());
        }
        return Some(RunCmd { prog: "codex", args, env: vec![] });
    }
    let (prog, model, env) = match agent {
        "opencode" => ("opencode", s.opencode_model.clone(), vec![]),
        // Kilo's own default is a paid model; its free router needs no credits.
        "kilo" => {
            let m = if s.kilo_model.is_empty() { "kilo/kilo-auto/free".to_string() } else { s.kilo_model.clone() };
            ("kilo", m, vec![])
        }
        "local" => {
            let m = if s.ollama_model.is_empty() { "gpt-oss-colmena:20b".to_string() } else { s.ollama_model.clone() };
            ("opencode", format!("ollama/{m}"), vec![("OPENCODE_CONFIG_CONTENT".to_string(), ollama_config(&m))])
        }
        _ => return None,
    };
    // Run headless, nobody can answer a permission prompt: without --auto the first one
    // ends the run. Each agent works in its own worktree and Colmena never pushes.
    let mut args = vec!["run".to_string(), "--auto".to_string()];
    if resume {
        args.push("--continue".into());
    }
    if !model.is_empty() {
        args.push("--model".into());
        args.push(model);
    }
    Some(RunCmd { prog, args, env })
}

fn ollama_up() -> bool {
    Command::new("curl")
        .args(["-s", "-m", "1", &format!("{OLLAMA_URL}/api/version")])
        .output()
        .map(|o| o.status.success() && !o.stdout.is_empty())
        .unwrap_or(false)
}

/// Starts Ollama if it is not running: its user service if there is one, else `ollama serve`.
pub fn ensure_ollama() -> anyhow::Result<()> {
    if ollama_up() {
        return Ok(());
    }
    let service = Command::new("systemctl")
        .args(["--user", "start", "ollama"])
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if !service {
        if !installed("ollama") {
            crate::bail_txt!("Ollama no está instalado; el agente local lo necesita", "Ollama is not installed; the local agent needs it");
        }
        Command::new("ollama")
            .arg("serve")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| crate::anyhow_txt!("no se pudo arrancar Ollama: {e}", "could not start Ollama: {e}"))?;
    }
    for _ in 0..40 {
        if ollama_up() {
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    crate::bail_txt!("Ollama no arrancó; ábrelo tú (systemctl --user start ollama) y reintenta", "Ollama did not start; open it yourself (systemctl --user start ollama) and try again")
}

fn installed(cmd: &str) -> bool {
    Command::new("sh")
        .args(["-c", &format!("command -v {cmd}")])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// How to install an agent: Omarchy's own installer if it is there, else the official command.
fn install_cmd(agent: &str, command: &str) -> String {
    if agent != "claude" && installed("omarchy-install-ai-cli") {
        return format!("omarchy-install-ai-cli {agent}");
    }
    command.to_string()
}

fn cli(id: &'static str, name: &'static str, command: &str) -> AgentInfo {
    let install = install_cmd(id, command);
    AgentInfo {
        id,
        name,
        ready: installed(id),
        hint: crate::txt!("instálalo con: {install}", "install it with: {install}"),
        install: Some(install),
    }
}

/// The programs Colmena itself needs, whatever the agents.
pub fn system_check() -> Vec<AgentInfo> {
    ["git", "python3"]
        .into_iter()
        .map(|id| AgentInfo {
            id,
            name: id,
            ready: installed(id),
            hint: crate::txt!("Instala el paquete {id} de tu distribución", "Install your distribution's {id} package"),
            install: None,
        })
        .collect()
}

#[derive(Serialize)]
pub struct AgentInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub ready: bool,
    /// What is missing when not ready.
    pub hint: String,
    /// The command that installs it, if a single one is enough.
    pub install: Option<String>,
}

pub fn ollama_models() -> Vec<String> {
    let Ok(out) = Command::new("ollama").arg("list").output() else { return vec![] };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .skip(1)
        .filter_map(|l| l.split_whitespace().next().map(String::from))
        .collect()
}

pub fn status() -> Vec<AgentInfo> {
    let ollama_up = ollama_up();
    let has_opencode = installed("opencode");
    vec![
        cli("claude", "Claude Code", "curl -fsSL https://claude.ai/install.sh | bash"),
        cli("opencode", crate::idioma::tr("OpenCode · gratis", "OpenCode · free"), "npm install -g opencode-ai"),
        cli("kilo", crate::idioma::tr("Kilo · gratis", "Kilo · free"), "npm install -g @kilocode/cli"),
        cli("codex", "Codex · ChatGPT", "npm install -g @openai/codex"),
        AgentInfo {
            id: "local",
            name: "Local · Ollama",
            // Colmena starts Ollama itself when a local task begins.
            ready: has_opencode && (ollama_up || installed("ollama")),
            hint: if !has_opencode {
                crate::idioma::tr("Necesita OpenCode", "Needs OpenCode").into()
            } else {
                crate::idioma::tr("Instala Ollama", "Install Ollama").into()
            },
            install: (has_opencode && !installed("ollama")).then(|| "curl -fsSL https://ollama.com/install.sh | sh".into()),
        },
    ]
}

/// Phrases agents' providers use when the account cannot go on (quota, credits, rate limits).
const OUT_OF_QUOTA: [&str; 10] = [
    "free usage limit",
    "hit your usage limit",
    "usage limit reached",
    "rate limit",
    "rate_limit",
    "insufficient_quota",
    "quota exceeded",
    "too many requests",
    "add credits",
    "out of credits",
];

/// Why a headless agent stopped answering, if its provider refused it after `since` (unix seconds):
/// read from the agent's own log (OpenCode and Kilo keep one) and from the task's output.
pub fn quota_error(agent: &str, since: u64, task_log: &std::path::Path) -> Option<String> {
    let home = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default());
    let dir = match agent {
        "opencode" => Some(home.join(".local/share/opencode/log")),
        "kilo" => Some(home.join(".local/share/kilo/log")),
        _ => None,
    };
    let since_iso = chrono::DateTime::from_timestamp(since as i64, 0)?.format("%Y-%m-%dT%H:%M:%S").to_string();
    let mut found = None;
    if let Some(dir) = dir {
        let mut files: Vec<_> = std::fs::read_dir(&dir).into_iter().flatten().flatten().map(|e| e.path()).collect();
        files.sort_by_key(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok());
        for f in files.iter().rev().take(2) {
            if let Some(why) = scan_agent_log(&tail_text(f, 400_000), &since_iso) {
                found = Some(why);
                break;
            }
        }
    }
    found.or_else(|| {
        // The task's own output: only lines that read as errors, not code the agent wrote.
        tail_text(task_log, 64_000).lines().rev().take(200).find_map(|l| {
            let low = l.to_lowercase();
            (low.contains("error") && OUT_OF_QUOTA.iter().any(|p| low.contains(p))).then(|| clean(l))
        })
    })
}

/// Error lines of an OpenCode/Kilo log (`timestamp=… level=ERROR …`) written after `since_iso`.
fn scan_agent_log(text: &str, since_iso: &str) -> Option<String> {
    text.lines().rev().take(4000).find_map(|l| {
        let ts = l.strip_prefix("timestamp=")?.get(..19)?;
        if ts < since_iso || !l.contains("level=ERROR") {
            return None;
        }
        let low = l.to_lowercase();
        OUT_OF_QUOTA.iter().any(|p| low.contains(p)).then(|| {
            let msg = l.split("error=").last().unwrap_or(l).split(". ").next().unwrap_or(l);
            clean(msg.trim_start_matches(|c| c == '"').trim_start_matches("AI_APICallError: "))
        })
    })
}

fn tail_text(path: &std::path::Path, max: u64) -> String {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(path) else { return String::new() };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let _ = f.seek(SeekFrom::Start(len.saturating_sub(max)));
    let mut buf = vec![];
    let _ = f.read_to_end(&mut buf);
    String::from_utf8_lossy(&buf).into_owned()
}

fn clean(s: &str) -> String {
    let s: String = s.chars().filter(|c| !c.is_control()).collect();
    s.chars().take(160).collect::<String>().trim().to_string()
}

#[cfg(test)]
mod quota_tests {
    use super::*;

    #[test]
    fn finds_the_free_limit_after_the_start_only() {
        let log = "timestamp=2026-12-16T19:30:10.593Z level=INFO run=1 message=evaluated\n\
timestamp=2026-12-16T19:30:28.526Z level=ERROR run=1 message=\"stream error\" providerID=opencode error.error=\"AI_APICallError: Free usage limit reached. Free models work in OpenCode\"\n";
        assert_eq!(scan_agent_log(log, "2026-12-16T19:00:00").as_deref(), Some("Free usage limit reached"));
        assert_eq!(scan_agent_log(log, "2026-12-16T19:31:00"), None);
        let kilo = "timestamp=2026-12-11T21:35:58.237Z level=ERROR run=2 message=process error=\"Add credits to continue, or switch to a free model\"";
        assert!(scan_agent_log(kilo, "2026-12-11T21:00:00").unwrap().starts_with("Add credits"));
        assert_eq!(scan_agent_log("timestamp=2026-12-16T19:30:28.526Z level=INFO rate limit", "2026-12-16T19:00:00"), None);
    }
}
