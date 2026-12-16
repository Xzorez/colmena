import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ITheme } from "@xterm/xterm";

export interface SystemTheme {
  name: string;
  colors: Record<string, string>;
  font: string;
  radius: number;
  gap: number;
  mode: string;
}

/** Rosa Nocturna, used when Omarchy's theme cannot be read. */
const FALLBACK: Record<string, string> = {
  accent: "#f5a3c7",
  selection: "#33334a",
  muted: "#6c6c80",
  background: "#101016",
  dark_background: "#0b0b10",
  darker_background: "#08080c",
  lighter_background: "#16161e",
  foreground: "#dcdce4",
  dark_foreground: "#9a9aae",
  light_foreground: "#e6e6ee",
  bright_foreground: "#f2f2f8",
  red: "#f07a8c",
  yellow: "#f2d38a",
  orange: "#f5b98a",
  green: "#9fd8a4",
  cyan: "#8fd8e0",
  blue: "#8fb4f5",
  magenta: "#c9a3f5",
  bright_red: "#f597a6",
  bright_yellow: "#f7e0a8",
  bright_green: "#b8e4bc",
  bright_cyan: "#aee4ea",
  bright_blue: "#adc8f8",
  bright_magenta: "#f8bcd7",
};

let current: SystemTheme = { name: "", colors: FALLBACK, font: "JetBrainsMono Nerd Font", radius: 0, gap: 10, mode: "dark" };
const listeners = new Set<(t: SystemTheme) => void>();

const c = (k: string) => current.colors[k] ?? FALLBACK[k];

function apply(t: SystemTheme) {
  current = { ...t, colors: { ...FALLBACK, ...t.colors }, font: t.font || "JetBrainsMono Nerd Font" };
  const s = document.documentElement.style;
  const vars: Record<string, string> = {
    "--bg": c("background"),
    "--bg-dark": c("dark_background"),
    "--bg-darker": c("darker_background"),
    "--bg-light": c("lighter_background"),
    "--fg": c("foreground"),
    "--fg-dim": c("dark_foreground"),
    "--fg-bright": c("bright_foreground"),
    "--muted": c("muted"),
    "--accent": c("accent"),
    "--selection": c("selection"),
    "--red": c("red"),
    "--green": c("green"),
    "--yellow": c("yellow"),
    "--orange": c("orange"),
    "--blue": c("blue"),
    "--magenta": c("magenta"),
    "--cyan": c("cyan"),
    "--font": `"${current.font}", "JetBrainsMono Nerd Font", ui-monospace, monospace`,
    "--radius": `${current.radius}px`,
    "--gap": `${current.gap}px`,
  };
  for (const [k, v] of Object.entries(vars)) s.setProperty(k, v);
  document.documentElement.dataset.mode = current.mode;
  listeners.forEach((fn) => fn(current));
}

export function terminalTheme(): ITheme {
  return {
    background: c("background"),
    foreground: c("foreground"),
    cursor: c("accent"),
    cursorAccent: c("background"),
    selectionBackground: c("selection"),
    black: c("lighter_background"),
    red: c("red"),
    green: c("green"),
    yellow: c("yellow"),
    blue: c("blue"),
    magenta: c("magenta"),
    cyan: c("cyan"),
    white: c("foreground"),
    brightBlack: c("muted"),
    brightRed: c("bright_red"),
    brightGreen: c("bright_green"),
    brightYellow: c("bright_yellow"),
    brightBlue: c("bright_blue"),
    brightMagenta: c("bright_magenta"),
    brightCyan: c("bright_cyan"),
    brightWhite: c("bright_foreground"),
  };
}

export const themeFont = () => `"${current.font}", "JetBrainsMono Nerd Font", ui-monospace, monospace`;

export function onTheme(fn: (t: SystemTheme) => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function startTheme() {
  apply(current);
  invoke<SystemTheme>("system_theme").then(apply).catch(() => {});
  listen<SystemTheme>("theme", (e) => apply(e.payload)).catch(() => {});
}
