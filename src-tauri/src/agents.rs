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
            anyhow::bail!("Ollama no está instalado; el agente local lo necesita");
        }
        Command::new("ollama")
            .arg("serve")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| anyhow::anyhow!("no se pudo arrancar Ollama: {e}"))?;
    }
    for _ in 0..40 {
        if ollama_up() {
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    anyhow::bail!("Ollama no arrancó; ábrelo tú (systemctl --user start ollama) y reintenta")
}

fn installed(cmd: &str) -> bool {
    Command::new("sh")
        .args(["-c", &format!("command -v {cmd}")])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[derive(Serialize)]
pub struct AgentInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub ready: bool,
    /// What is missing when not ready.
    pub hint: String,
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
        AgentInfo {
            id: "claude",
            name: "Claude Code",
            ready: installed("claude"),
            hint: "Instala Claude Code".into(),
        },
        AgentInfo {
            id: "opencode",
            name: "OpenCode · gratis",
            ready: has_opencode,
            hint: "Instala OpenCode: omarchy-install-ai-cli opencode".into(),
        },
        AgentInfo {
            id: "kilo",
            name: "Kilo · gratis",
            ready: installed("kilo"),
            hint: "Instala Kilo: omarchy-install-ai-cli kilo".into(),
        },
        AgentInfo {
            id: "local",
            name: "Local · Ollama",
            // Colmena starts Ollama itself when a local task begins.
            ready: has_opencode && (ollama_up || installed("ollama")),
            hint: if !has_opencode {
                "Necesita OpenCode".into()
            } else {
                "Instala Ollama".into()
            },
        },
    ]
}
