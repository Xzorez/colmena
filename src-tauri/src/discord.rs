//! Discord Rich Presence through the local IPC socket (Discord itself, or arRPC in Vesktop).
//! Everything here is best effort: without Discord open, Colmena just tries again later.

use crate::engine::Engine;
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Public id of the "Colmena" application in Discord's developer portal (not a secret).
/// Empty: the feature stays off. COLMENA_DISCORD_ID overrides it for testing.
const APP_ID: &str = "1585036431527518308";
/// Where the button, the title and the picture of the card lead.
const WEB: &str = "https://xzorez.github.io/colmena/";
/// Discord accepts 5 updates every 20 s.
const EVERY: Duration = Duration::from_secs(5);
const HANDSHAKE: u32 = 0;
const FRAME: u32 = 1;
const CLOSE: u32 = 2;

/// What Discord should show; None hides Colmena.
#[derive(Clone, Debug, PartialEq)]
pub struct Presence {
    pub details: String,
    pub state: String,
}

/// The two lines of the card. The project name only goes out if the user asked for it.
pub fn describe(project: Option<&str>, working: usize, done: usize, total: usize, planning: bool) -> Presence {
    let details = match project {
        Some(p) => crate::txt!("En {}", "In {}", p.chars().take(60).collect::<String>()),
        None => crate::idioma::tr("Dirigiendo agentes de programación", "Leading a team of coding agents").into(),
    };
    let mut state = if planning {
        crate::idioma::tr("Planificando un objetivo", "Planning a goal").into()
    } else {
        match working {
            0 => crate::idioma::tr("Sin agentes trabajando", "No agents working").to_string(),
            1 => crate::idioma::tr("1 agente trabajando", "1 agent working").into(),
            n => crate::txt!("{n} agentes trabajando", "{n} agents working"),
        }
    };
    if total > 0 {
        state += &crate::txt!(" · {done}/{total} tareas", " · {done}/{total} tasks");
    }
    Presence { details, state }
}

fn sockets() -> Vec<PathBuf> {
    let dirs = ["XDG_RUNTIME_DIR", "TMPDIR"]
        .iter()
        .filter_map(std::env::var_os)
        .map(PathBuf::from)
        .chain([PathBuf::from("/tmp")]);
    dirs.flat_map(|d| {
        ["", "app/com.discordapp.Discord", "app/dev.vencord.Vesktop", "snap.discord"]
            .into_iter()
            .flat_map(move |sub| {
                let d = d.join(sub);
                (0..10).map(move |n| d.join(format!("discord-ipc-{n}")))
            })
    })
    .filter(|p| p.exists())
    .collect()
}

fn send(s: &mut UnixStream, op: u32, body: &Value) -> Result<()> {
    let body = serde_json::to_vec(body)?;
    let mut frame = Vec::with_capacity(8 + body.len());
    frame.extend(op.to_le_bytes());
    frame.extend((body.len() as u32).to_le_bytes());
    frame.extend(body);
    Ok(s.write_all(&frame)?)
}

fn receive(s: &mut UnixStream) -> Result<Value> {
    let mut head = [0u8; 8];
    s.read_exact(&mut head)?;
    let op = u32::from_le_bytes(head[..4].try_into()?);
    let len = u32::from_le_bytes(head[4..].try_into()?) as usize;
    if len > 1 << 20 {
        bail!("respuesta demasiado grande");
    }
    let mut body = vec![0; len];
    s.read_exact(&mut body)?;
    if op == CLOSE {
        bail!("Discord cerró la conexión: {}", String::from_utf8_lossy(&body));
    }
    Ok(serde_json::from_slice(&body)?)
}

fn connect(path: &PathBuf, app_id: &str) -> Result<UnixStream> {
    let mut s = UnixStream::connect(path).context("no conecta")?;
    s.set_read_timeout(Some(Duration::from_secs(5)))?;
    s.set_write_timeout(Some(Duration::from_secs(5)))?;
    send(&mut s, HANDSHAKE, &json!({"v": 1, "client_id": app_id}))?;
    receive(&mut s)?;
    Ok(s)
}

fn publish(s: &mut UnixStream, p: Option<&Presence>, since: u64) -> Result<()> {
    let activity = p.map(|p| {
        json!({
            "details": p.details,
            "details_url": WEB,
            "state": p.state,
            "timestamps": {"start": since * 1000},
            "assets": {"large_image": "colmena", "large_text": "Colmena", "large_url": WEB},
            "buttons": [{"label": crate::idioma::tr("Conocer Colmena", "Discover Colmena"), "url": WEB}],
        })
    });
    let nonce = uuid::Uuid::new_v4().to_string();
    send(s, FRAME, &json!({
        "cmd": "SET_ACTIVITY",
        "nonce": nonce,
        "args": {"pid": std::process::id(), "activity": activity},
    }))?;
    let r = receive(s)?;
    if r["evt"] == "ERROR" {
        bail!("Discord rechazó la actividad: {}", r["data"]["message"]);
    }
    Ok(())
}

pub fn watch(engine: Arc<Engine>) {
    let app_id = std::env::var("COLMENA_DISCORD_ID").unwrap_or_else(|_| APP_ID.into());
    if app_id.is_empty() {
        return;
    }
    let since = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    thread::spawn(move || {
        let mut conn: Option<UnixStream> = None;
        let mut shown: Option<Presence> = None;
        let mut beats = 0u32;
        loop {
            let want = engine.presence();
            if conn.is_none() && want.is_some() {
                conn = sockets().iter().find_map(|p| connect(p, &app_id).ok());
                shown = None;
            }
            // Repeat it every minute even if nothing changed: that is how we notice Discord closed.
            if let Some(s) = conn.as_mut().filter(|_| want != shown || beats % 12 == 0) {
                match publish(s, want.as_ref(), since) {
                    Ok(()) => shown = want.clone(),
                    Err(_) => conn = None,
                }
            }
            if want.is_none() {
                conn = None;
                shown = None;
            }
            beats = beats.wrapping_add(1);
            thread::sleep(EVERY);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::net::UnixListener;

    #[test]
    fn hides_the_project_unless_asked() {
        let p = describe(None, 3, 2, 9, false);
        assert_eq!(p.details, "Dirigiendo agentes de programación");
        assert_eq!(p.state, "3 agentes trabajando · 2/9 tareas");
        assert_eq!(describe(Some("submarino"), 1, 0, 0, false).details, "En submarino");
        assert_eq!(describe(None, 0, 0, 0, true).state, "Planificando un objetivo");
    }

    #[test]
    fn speaks_the_discord_protocol() {
        let path = std::env::temp_dir().join(format!("colmena-discord-{}", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let server = UnixListener::bind(&path).unwrap();
        let t = thread::spawn(move || {
            let (mut s, _) = server.accept().unwrap();
            let hello = receive(&mut s).unwrap();
            send(&mut s, FRAME, &json!({"cmd": "DISPATCH", "evt": "READY"})).unwrap();
            let set = receive(&mut s).unwrap();
            send(&mut s, FRAME, &json!({"cmd": "SET_ACTIVITY", "evt": null})).unwrap();
            let bad = receive(&mut s).unwrap();
            send(&mut s, FRAME, &json!({"evt": "ERROR", "data": {"message": "no"}})).unwrap();
            (hello, set, bad)
        });
        let mut c = connect(&path, "123").unwrap();
        publish(&mut c, Some(&describe(None, 1, 0, 2, false)), 10).unwrap();
        assert!(publish(&mut c, None, 10).is_err());
        let (hello, set, bad) = t.join().unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!(hello, json!({"v": 1, "client_id": "123"}));
        assert_eq!(set["args"]["activity"]["state"], "1 agente trabajando · 0/2 tareas");
        assert_eq!(set["args"]["activity"]["timestamps"]["start"], 10_000);
        assert_eq!(set["args"]["activity"]["buttons"][0]["url"], WEB);
        assert!(bad["args"]["activity"].is_null());
    }
}
