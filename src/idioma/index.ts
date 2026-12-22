import { invoke } from "@tauri-apps/api/core";
import en from "./en";

export type Idioma = "es" | "en";

let idioma: Idioma = "es";

/** Asks Colmena for the language. It must finish before any other module of the interface loads. */
export async function cargarIdioma() {
  idioma = await invoke<Idioma>("language").catch(() => "es" as const);
  document.documentElement.lang = idioma;
}

export const idiomaActual = () => idioma;
export const locale = () => (idioma === "en" ? "en-US" : "es-ES");

/** Saves the language and reloads the interface; the agents keep working behind it. */
export async function cambiarIdioma(nuevo: Idioma) {
  await invoke("set_language", { language: nuevo });
  location.reload();
}

/** The text in the user's language. The key is the Spanish text; {0}, {1}… take the values. */
export function tr(texto: string, ...valores: unknown[]): string {
  const s = idioma === "en" ? (en[texto] ?? texto) : texto;
  return valores.length ? s.replace(/\{(\d+)\}/g, (_, n) => String(valores[+n])) : s;
}
