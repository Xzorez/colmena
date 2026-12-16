//! Game assets with the local AI: the `colmena-asset` tool (NoctQ images, Pixal3D models in
//! ComfyUI) and the project's gallery in .colmena/assets.

use anyhow::{bail, Context, Result};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

const TOOL: &str = include_str!("../../herramientas/colmena-asset");
const CAPTURE_TOOL: &str = include_str!("../../herramientas/colmena-captura");

fn home() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_default())
}

fn tool_path() -> PathBuf {
    home().join(".local/bin/colmena-asset")
}

/// Installs (or updates) the tools in ~/.local/bin, where the agents' PATH finds them.
pub fn install_tool() {
    for (name, text) in [("colmena-asset", TOOL), ("colmena-captura", CAPTURE_TOOL)] {
        let path = home().join(".local/bin").join(name);
        if fs::read_to_string(&path).is_ok_and(|s| s == text) {
            continue;
        }
        let _ = fs::create_dir_all(path.parent().unwrap());
        if fs::write(&path, text).is_ok() {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o755));
        }
    }
}

/// Screenshots work for this project: a Godot game, and gamescope to run it without a window.
pub fn can_capture(project: &Path) -> bool {
    project.join("project.godot").is_file()
        && Command::new("sh").args(["-c", "command -v gamescope"]).output().is_ok_and(|o| o.status.success())
}

/// The tool can work: it is installed and so is ComfyUI.
pub fn available() -> bool {
    tool_path().exists() && home().join("Work/comfyui/main.py").exists()
}

/// What the agents and the orchestrator are told about the tools.
pub fn prompt_hint() -> String {
    if !available() {
        return CAPTURE_HINT.to_string();
    }
    format!("{CAPTURE_HINT}{ASSETS_HINT}")
}

const ASSETS_HINT: &str = "Assets con IA local: si la tarea necesita imágenes (iconos, sprites, texturas, fondos, UI) o modelos 3D, puedes \
generarlos con `colmena-asset` (lee `colmena-asset --help`). `colmena-asset imagen \"descripción en inglés con el estilo\" \
-o ruta.png [--tam 256x256] [--transparente]` tarda unos 20 s; `colmena-asset 3d \"descripción\" -o ruta.glb [--caras 6000]` \
hace un modelo low-poly con texturas en ~1-2 min. Todo se dibuja con el estilo común del proyecto (`colmena-asset estilo` \
lo muestra; no lo cambies sin que lo pida el usuario), así que describe solo el objeto. Si la tarea pide no usar assets o \
hacerlo todo con código, respétalo.\n\n";

const CAPTURE_HINT: &str = "Ver el juego: en proyectos de Godot, `colmena-captura` lo ejecuta sin ventana, imprime las rutas \
de unas capturas (ábrelas para mirarlas) y los errores del juego. Úsalo para comprobar lo visual de tu trabajo antes de entregar.\n\n";

/// Frees ComfyUI's memory, for a local model that needs the GPU.
pub fn free_comfy() {
    let _ = Command::new("curl")
        .args(["-s", "-m", "3", "-X", "POST", "-H", "Content-Type: application/json",
               "-d", r#"{"unload_models":true,"free_memory":true}"#, "http://127.0.0.1:8188/free"])
        .output();
}

fn gallery(project: &Path) -> PathBuf {
    project.join(".colmena/assets")
}

fn style_file(project: &Path) -> PathBuf {
    gallery(project).join("estilo.txt")
}

/// The style every asset of the project is drawn with.
pub fn style(project: &Path) -> String {
    fs::read_to_string(style_file(project)).map(|s| s.trim().to_string()).unwrap_or_default()
}

pub fn set_style(project: &Path, text: &str) -> Result<()> {
    fs::create_dir_all(gallery(project))?;
    let text = text.trim();
    if text.is_empty() {
        let _ = fs::remove_file(style_file(project));
    } else {
        fs::write(style_file(project), format!("{text}\n"))?;
    }
    Ok(())
}

/// The gallery, newest first.
pub fn list(project: &Path) -> Vec<serde_json::Value> {
    let Ok(text) = fs::read_to_string(gallery(project).join("indice.jsonl")) else { return vec![] };
    let mut out: Vec<serde_json::Value> = text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    out.reverse();
    out.truncate(300);
    out
}

/// A gallery file as a data URL, to show it in the window.
pub fn data_url(project: &Path, name: &str) -> Result<String> {
    file_url(&gallery(project), name)
}

/// A file of `dir` (plain name, no paths) as a data URL.
pub fn file_url(dir: &Path, name: &str) -> Result<String> {
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)) || name.starts_with('.') {
        bail!("nombre no válido");
    }
    let bytes = fs::read(dir.join(name)).with_context(|| format!("no existe {name}"))?;
    let mime = match name.rsplit('.').next().unwrap_or("") {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "glb" => "model/gltf-binary",
        _ => "application/octet-stream",
    };
    Ok(format!("data:{mime};base64,{}", base64(&bytes)))
}

// ------------------------------------------------------------------ pizarra

fn pizarra_dir(project: &Path) -> PathBuf {
    project.join(".colmena/pizarra")
}

/// The whiteboard of the project (JSON), or "" if it has none yet.
pub fn pizarra_read(project: &Path) -> String {
    fs::read_to_string(project.join(".colmena/pizarra.json")).unwrap_or_default()
}

pub fn pizarra_write(project: &Path, json: &str) -> Result<()> {
    serde_json::from_str::<serde_json::Value>(json).context("la pizarra no es JSON válido")?;
    let path = project.join(".colmena/pizarra.json");
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json)?;
    fs::rename(&tmp, &path)?;
    Ok(())
}

/// Stores an image pasted on the whiteboard (a data URL) and returns its file name.
pub fn pizarra_image(project: &Path, data_url: &str) -> Result<String> {
    let (head, data) = data_url.split_once(',').context("imagen no válida")?;
    let ext = match head {
        h if h.contains("image/png") => "png",
        h if h.contains("image/jpeg") => "jpg",
        h if h.contains("image/webp") => "webp",
        h if h.contains("image/gif") => "gif",
        _ => bail!("solo se pueden pegar imágenes PNG, JPEG, WebP o GIF"),
    };
    let bytes = unbase64(data).context("imagen dañada")?;
    let dir = pizarra_dir(project);
    fs::create_dir_all(&dir)?;
    let name = format!("{}.{ext}", uuid::Uuid::new_v4().simple());
    fs::write(dir.join(&name), bytes)?;
    Ok(name)
}

pub fn pizarra_file(project: &Path, name: &str) -> Result<String> {
    file_url(&pizarra_dir(project), name)
}

fn unbase64(s: &str) -> Option<Vec<u8>> {
    let val = |c: u8| -> Option<u32> {
        Some(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        } as u32)
    };
    let clean: Vec<u8> = s.bytes().filter(|c| !c.is_ascii_whitespace() && *c != b'=').collect();
    let mut out = Vec::with_capacity(clean.len() * 3 / 4);
    for chunk in clean.chunks(4) {
        let mut n = 0u32;
        for (i, &c) in chunk.iter().enumerate() {
            n |= val(c)? << (18 - 6 * i);
        }
        let bytes = [(n >> 16) as u8, (n >> 8) as u8, n as u8];
        out.extend_from_slice(&bytes[..chunk.len().saturating_sub(1)]);
    }
    Some(out)
}

fn base64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::with_capacity(data.len().div_ceil(3) * 4);
    for c in data.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            if i <= c.len() {
                s.push(T[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                s.push('=');
            }
        }
    }
    s
}

/// A path inside the project for a new asset: relative, no "..", with the right extension.
pub fn check_target(path: &str, ext: &str) -> Result<String> {
    let p = path.trim().trim_start_matches("./");
    if p.is_empty() || p.starts_with('/') || p.split('/').any(|c| c == ".." || c.is_empty()) || p.starts_with(".colmena") {
        bail!("La ruta tiene que ser relativa al proyecto, por ejemplo assets/iconos/madera.{ext}");
    }
    if !p.to_lowercase().ends_with(&format!(".{ext}")) {
        bail!("La ruta tiene que acabar en .{ext}");
    }
    Ok(p.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_the_standard() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64(&[0xff, 0xfe, 0x00]), "//4A");
    }

    #[test]
    fn unbase64_reverses_base64() {
        for sample in [&b""[..], b"f", b"fo", b"foo", b"foobar", &[0xff, 0xfe, 0x00, 0x01]] {
            assert_eq!(unbase64(&base64(sample)).unwrap(), sample);
        }
        assert!(unbase64("**").is_none());
    }

    #[test]
    fn targets_stay_inside_the_project() {
        assert_eq!(check_target("./assets/a.png", "png").unwrap(), "assets/a.png");
        assert!(check_target("/etc/a.png", "png").is_err());
        assert!(check_target("assets/../../a.png", "png").is_err());
        assert!(check_target(".colmena/a.png", "png").is_err());
        assert!(check_target("assets/a.glb", "png").is_err());
        assert!(check_target("assets/a.GLB", "glb").is_ok());
    }

    #[test]
    fn data_url_refuses_paths() {
        let p = Path::new("/tmp");
        assert!(data_url(p, "../x.png").is_err());
        assert!(data_url(p, "a/b.png").is_err());
        assert!(data_url(p, "").is_err());
    }
}
