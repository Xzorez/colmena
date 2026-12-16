//! Follows the Omarchy theme: colors, font, corner radius and gaps.

use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Serialize, Clone, Default)]
pub struct SystemTheme {
    /// Theme name, e.g. "rosa-nocturna". Empty outside Omarchy.
    pub name: String,
    /// Every key of colors.toml (accent, background, red, bright_blue, ...).
    pub colors: HashMap<String, String>,
    pub font: String,
    pub radius: u32,
    pub gap: u32,
    pub mode: String,
}

fn state_dir() -> PathBuf {
    let home = std::env::var("HOME").unwrap_or_default();
    PathBuf::from(home).join(".local/state/omarchy/current")
}

fn hypr_int(option: &str) -> Option<u32> {
    let out = Command::new("hyprctl").args(["getoption", option, "-j"]).output().ok()?;
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).ok()?;
    if let Some(i) = v.get("int").and_then(|i| i.as_u64()) {
        return Some(i as u32);
    }
    // gaps_out comes back as "css gap data: 10 10 10 10"
    v.get("custom")
        .and_then(|c| c.as_str())
        .and_then(|s| s.split_whitespace().next()?.parse().ok())
}

fn font() -> String {
    if let Ok(out) = Command::new("omarchy").args(["font", "current"]).output() {
        let f = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if out.status.success() && !f.is_empty() {
            return f;
        }
    }
    String::new()
}

pub fn read() -> SystemTheme {
    let dir = state_dir();
    let mut colors = HashMap::new();
    let mut mode = "dark".to_string();
    if let Ok(text) = fs::read_to_string(dir.join("theme/colors.toml")) {
        if let Ok(table) = text.parse::<toml::Table>() {
            for (k, v) in table {
                if let Some(s) = v.as_str() {
                    if k == "mode" {
                        mode = s.to_string();
                    } else {
                        colors.insert(k, s.to_string());
                    }
                }
            }
        }
    }
    SystemTheme {
        name: fs::read_to_string(dir.join("theme.name")).unwrap_or_default().trim().to_string(),
        colors,
        font: font(),
        radius: hypr_int("decoration:rounding").unwrap_or(0),
        gap: hypr_int("general:gaps_out").unwrap_or(10).min(24),
        mode,
    }
}

/// Emits "theme" whenever Omarchy switches theme or font.
pub fn watch(app: AppHandle) {
    thread::spawn(move || {
        let stamp = || {
            let dir = state_dir();
            (
                fs::read_to_string(dir.join("theme.generation")).unwrap_or_default(),
                fs::metadata(dir.join("theme/colors.toml")).and_then(|m| m.modified()).ok(),
                fs::metadata(dir.join("theme/foot.ini")).and_then(|m| m.modified()).ok(),
            )
        };
        let mut last = stamp();
        loop {
            thread::sleep(Duration::from_secs(2));
            let now = stamp();
            if now != last {
                last = now;
                thread::sleep(Duration::from_millis(300));
                let _ = app.emit("theme", read());
            }
        }
    });
}
