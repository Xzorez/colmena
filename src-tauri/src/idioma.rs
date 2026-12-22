//! The interface's language. Rust texts carry both versions side by side: `txt!("es", "en", args…)`.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};

static ENGLISH: AtomicBool = AtomicBool::new(false);

pub fn english() -> bool {
    ENGLISH.load(Ordering::Relaxed)
}

/// The fixed text in the user's language.
pub fn tr(es: &'static str, en: &'static str) -> &'static str {
    if english() { en } else { es }
}

fn file(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join("idioma"))
}

/// The saved language or, the first time, Spanish for Spanish systems and English for the rest.
pub fn load(app: &AppHandle) {
    let saved = file(app).and_then(|f| std::fs::read_to_string(f).ok()).unwrap_or_default();
    let locale = ["LC_ALL", "LC_MESSAGES", "LANG"].iter().filter_map(|k| std::env::var(k).ok()).find(|v| !v.is_empty());
    ENGLISH.store(is_english(saved.trim(), locale.as_deref().unwrap_or("")), Ordering::Relaxed);
}

fn is_english(saved: &str, locale: &str) -> bool {
    match saved {
        "es" => false,
        "en" => true,
        _ => !locale.starts_with("es"),
    }
}

pub fn save(app: &AppHandle, language: &str) -> anyhow::Result<()> {
    if !["es", "en"].contains(&language) {
        anyhow::bail!("idioma desconocido: {language}");
    }
    if let Some(f) = file(app) {
        std::fs::create_dir_all(f.parent().unwrap())?;
        std::fs::write(f, language)?;
    }
    ENGLISH.store(language == "en", Ordering::Relaxed);
    Ok(())
}

/// Added to every prompt when the user does not read Spanish: Colmena's prompts are in Spanish.
pub fn prompt_hint() -> &'static str {
    tr("", "IMPORTANT: the user speaks English. These instructions are in Spanish, but write everything the user will read in \
English: your answers, task titles and instructions, commit messages, documentation, whiteboard boards and the shared memory. \
This overrides any instruction above to write in Spanish. Keep file names, commands and JSON keys exactly as given.\n\n")
}

/// Like format!, with the Spanish and the English text.
#[macro_export]
macro_rules! txt {
    ($es:literal, $en:literal $(, $($a:tt)*)?) => {
        if $crate::idioma::english() { format!($en $(, $($a)*)?) } else { format!($es $(, $($a)*)?) }
    };
}
#[macro_export]
macro_rules! bail_txt {
    ($($a:tt)*) => { anyhow::bail!("{}", $crate::txt!($($a)*)) };
}
#[macro_export]
macro_rules! anyhow_txt {
    ($($a:tt)*) => { anyhow::anyhow!("{}", $crate::txt!($($a)*)) };
}

#[cfg(test)]
mod tests {
    use super::is_english;

    #[test]
    fn follows_the_system_until_the_user_chooses() {
        assert!(!is_english("", "es_ES.UTF-8"));
        assert!(is_english("", "de_DE.UTF-8"));
        assert!(is_english("en", "es_ES.UTF-8"));
        assert!(!is_english("es", "en_US.UTF-8"));
    }
}
