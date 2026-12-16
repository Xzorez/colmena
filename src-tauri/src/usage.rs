//! Tokens and API-equivalent cost of each task, read from the agents' own records:
//! Claude Code transcripts (~/.claude/projects) and the OpenCode / Kilo databases.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Usage {
    #[serde(default)]
    pub input: u64,
    #[serde(default)]
    pub output: u64,
    #[serde(default)]
    pub cache_read: u64,
    #[serde(default)]
    pub cache_write: u64,
    /// API-equivalent cost in USD.
    #[serde(default)]
    pub cost: f64,
    /// Cost and output tokens per model.
    #[serde(default)]
    pub models: BTreeMap<String, ModelUsage>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct ModelUsage {
    pub tokens: u64,
    pub cost: f64,
}

impl Usage {
    fn add(&mut self, model: &str, input: u64, output: u64, read: u64, write: u64, cost: f64) {
        self.input += input;
        self.output += output;
        self.cache_read += read;
        self.cache_write += write;
        self.cost += cost;
        let m = self.models.entry(model.to_string()).or_default();
        m.tokens += input + output + read + write;
        m.cost += cost;
    }
}

/// (input, output, cache read) USD per million tokens. Cache writes are 1.25× input
/// for 5 minutes and 2× input for 1 hour.
fn price(model: &str) -> Option<(f64, f64, f64)> {
    let m = model.trim_start_matches("anthropic/").trim_start_matches("anthropic.");
    let table: &[(&str, f64, f64, Option<f64>)] = &[
        ("claude-fable-5-2", 8.0, 40.0, Some(0.20)),
        ("claude-mythos-5-2", 8.0, 40.0, Some(0.20)),
        ("claude-fable-5-1", 10.0, 50.0, None),
        ("claude-mythos-5-1", 10.0, 50.0, None),
        ("claude-fable-5", 10.0, 50.0, None),
        ("claude-mythos-5", 10.0, 50.0, None),
        ("claude-opus-5-5", 4.0, 20.0, Some(0.20)),
        ("claude-opus-5", 5.0, 25.0, None),
        ("claude-opus-4-8", 5.0, 25.0, None),
        ("claude-opus-4-7", 5.0, 25.0, None),
        ("claude-opus-4-6", 5.0, 25.0, None),
        ("claude-opus-4-5", 5.0, 25.0, None),
        ("claude-opus-4", 15.0, 75.0, None),
        ("claude-sonnet-5-5", 2.0, 10.0, Some(0.10)),
        ("claude-sonnet-5", 2.0, 10.0, None),
        ("claude-sonnet-4", 3.0, 15.0, None),
        ("claude-3-7-sonnet", 3.0, 15.0, None),
        ("claude-haiku-5-5", 0.10, 0.50, None),
        ("claude-haiku-4-5", 1.0, 5.0, None),
        ("claude-3-5-haiku", 0.8, 4.0, None),
    ];
    // Longest prefix first, so claude-opus-5-5 never matches claude-opus-5.
    let mut best: Option<&(&str, f64, f64, Option<f64>)> = None;
    for row in table {
        if m.starts_with(row.0) && best.map_or(true, |b| row.0.len() > b.0.len()) {
            best = Some(row);
        }
    }
    best.map(|(_, i, o, r)| (*i, *o, r.unwrap_or(i * 0.1)))
}

fn claude_config_dir() -> PathBuf {
    if let Ok(d) = std::env::var("CLAUDE_CONFIG_DIR") {
        if !d.is_empty() {
            return PathBuf::from(d);
        }
    }
    if let Ok(out) = Command::new("omarchy-agent-account-home").arg("claude").output() {
        let d = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if out.status.success() && !d.is_empty() {
            return PathBuf::from(d);
        }
    }
    PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".claude")
}

/// Claude Code names a project folder after its path, with every other character as "-".
fn claude_project_dir(cwd: &Path) -> PathBuf {
    let name: String = cwd
        .display()
        .to_string()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    claude_config_dir().join("projects").join(name)
}

fn claude_usage(cwd: &Path, u: &mut Usage) {
    let Ok(entries) = fs::read_dir(claude_project_dir(cwd)) else { return };
    let mut seen = HashSet::new();
    for e in entries.flatten() {
        let p = e.path();
        if p.extension().and_then(|x| x.to_str()) != Some("jsonl") {
            continue;
        }
        let Ok(text) = fs::read_to_string(&p) else { continue };
        for line in text.lines() {
            if !line.contains("\"usage\"") {
                continue;
            }
            let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else { continue };
            let Some(msg) = v.get("message") else { continue };
            let Some(usage) = msg.get("usage") else { continue };
            // Streamed replies repeat the same message id; count each once.
            if let Some(id) = msg.get("id").and_then(|i| i.as_str()) {
                if !seen.insert(id.to_string()) {
                    continue;
                }
            }
            let n = |k: &str| usage.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
            let model = msg.get("model").and_then(|m| m.as_str()).unwrap_or("claude");
            if model.starts_with('<') {
                continue; // synthetic messages
            }
            let (input, output, read, write) = (
                n("input_tokens"),
                n("output_tokens"),
                n("cache_read_input_tokens"),
                n("cache_creation_input_tokens"),
            );
            let w1h = usage
                .get("cache_creation")
                .and_then(|c| c.get("ephemeral_1h_input_tokens"))
                .and_then(|x| x.as_u64())
                .unwrap_or(0)
                .min(write);
            let w5m = write - w1h;
            let cost = price(model)
                .map(|(pi, po, pr)| {
                    (input as f64 * pi
                        + output as f64 * po
                        + read as f64 * pr
                        + w5m as f64 * pi * 1.25
                        + w1h as f64 * pi * 2.0)
                        / 1_000_000.0
                })
                .unwrap_or(0.0);
            u.add(model, input, output, read, write, cost);
        }
    }
}

/// OpenCode and Kilo keep one row per session with its totals.
fn sqlite_usage(db: &Path, cwd: &Path, u: &mut Usage) {
    if !db.exists() {
        return;
    }
    let Ok(conn) = rusqlite::Connection::open_with_flags(db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return;
    };
    let _ = conn.busy_timeout(std::time::Duration::from_millis(500));
    let Ok(mut stmt) = conn.prepare(
        "select coalesce(model,''), cost, tokens_input, tokens_output + tokens_reasoning, \
         tokens_cache_read, tokens_cache_write from session where directory = ?1",
    ) else {
        return;
    };
    let rows = stmt.query_map([cwd.display().to_string()], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, f64>(1)?,
            r.get::<_, i64>(2)?,
            r.get::<_, i64>(3)?,
            r.get::<_, i64>(4)?,
            r.get::<_, i64>(5)?,
        ))
    });
    let Ok(rows) = rows else { return };
    for (model, cost, i, o, cr, cw) in rows.flatten() {
        let name = serde_json::from_str::<serde_json::Value>(&model)
            .ok()
            .and_then(|v| {
                let id = v.get("id")?.as_str()?.to_string();
                Some(match v.get("providerID").and_then(|p| p.as_str()) {
                    Some(p) => format!("{p}/{id}"),
                    None => id,
                })
            })
            .unwrap_or(model);
        let name = if name.is_empty() { "desconocido".to_string() } else { name };
        u.add(&name, i.max(0) as u64, o.max(0) as u64, cr.max(0) as u64, cw.max(0) as u64, cost);
    }
}

/// Everything a task's agent spent in its worktree.
pub fn task_usage(agent: &str, worktree: &Path) -> Usage {
    let mut u = Usage::default();
    let data = PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".local/share");
    match agent {
        "claude" => claude_usage(worktree, &mut u),
        "kilo" => sqlite_usage(&data.join("kilo/kilo-rc.db"), worktree, &mut u),
        _ => sqlite_usage(&data.join("opencode/opencode.db"), worktree, &mut u),
    }
    u
}
