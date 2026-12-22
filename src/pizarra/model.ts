import { tr } from "../idioma";
// Data of the whiteboard (.colmena/pizarra.json): boards with cards and the lines between them.

export type Kind =
  | "nota"
  | "tareas"
  | "titulo"
  | "enlace"
  | "imagen"
  | "modelo"
  | "captura"
  | "columna"
  | "tablero"
  | "color"
  | "boceto";

export interface Todo {
  id: string;
  text: string;
  done: boolean;
}

export interface Item {
  id: string;
  kind: Kind;
  x: number;
  y: number;
  w: number;
  /** Fixed height (images, sketches). Undefined: as tall as the content. */
  h?: number;
  text?: string;
  color?: string;
  title?: string;
  todos?: Todo[];
  url?: string;
  /** Image file: a gallery file or one pasted on the whiteboard. */
  file?: string;
  from?: "galeria" | "pizarra";
  /** Model of a 3D card, and where it is (default: the gallery). */
  glb?: string;
  glbFrom?: "galeria" | "pizarra";
  /** Cards stacked in a column, top to bottom. */
  children?: string[];
  /** The column holding this card. */
  parent?: string;
  /** The board a board card opens. */
  board?: string;
  /** An image or model being generated from this note: the gallery tag to wait for, and what it is. */
  generating?: string;
  genKind?: "imagen" | "3d";
  /** Sketch: polylines [x0, y0, x1, y1, …] in card coordinates, with their colour. */
  strokes?: { c: string; p: number[] }[];
}

export interface Link {
  id: string;
  from: string;
  to: string;
  label?: string;
  color?: string;
  /** Arrowhead at the end (default true). */
  arrow?: boolean;
}

export interface View {
  x: number;
  y: number;
  z: number;
}

export interface Board {
  name: string;
  items: Item[];
  links: Link[];
  view: View;
}

export interface Data {
  version: 1;
  boards: Record<string, Board>;
}

export const ROOT = "inicio";

/** What `colmena-pizarra montar` adds: per board, new items and links (and the name of a new board). */
export interface Op {
  id: string;
  boards: Record<string, { name?: string; view?: View; items?: Item[]; links?: Link[] }>;
}

/** Applies an op; what is already there (same id) is left alone, so applying twice is harmless. */
export function applyOp(d: Data, op: Op): Data {
  const boards = { ...d.boards };
  for (const [id, ch] of Object.entries(op.boards)) {
    const b = boards[id] ?? { name: ch.name ?? tr("Tablero"), items: [], links: [], view: ch.view ?? { x: 80, y: 80, z: 1 } };
    const has = new Set([...b.items.map((i) => i.id), ...b.links.map((l) => l.id)]);
    boards[id] = {
      ...b,
      items: [...b.items, ...(ch.items ?? []).filter((i) => !has.has(i.id))],
      links: [...b.links, ...(ch.links ?? []).filter((l) => !has.has(l.id))],
    };
  }
  return { ...d, boards };
}

export const uid = () => Math.random().toString(36).slice(2, 10);

export const emptyBoard = (name: string): Board => ({ name, items: [], links: [], view: { x: 80, y: 80, z: 1 } });

export function emptyData(): Data {
  return { version: 1, boards: { [ROOT]: emptyBoard(tr("Inicio")) } };
}

/** Reads the saved JSON; old or damaged files start over without crashing. */
export function parseData(text: string): Data {
  try {
    const d = JSON.parse(text) as Data;
    if (d && d.version === 1 && d.boards && d.boards[ROOT]) return d;
  } catch {
    /* empty or damaged */
  }
  return emptyData();
}

/** Card colours: names of the theme's colours (empty: the default card). */
export const COLORS: [string, string][] = [
  ["", tr("Normal")],
  ["yellow", tr("Amarillo")],
  ["orange", tr("Naranja")],
  ["red", tr("Rojo")],
  ["magenta", tr("Rosa")],
  ["blue", tr("Azul")],
  ["cyan", tr("Cian")],
  ["green", tr("Verde")],
];

export const LINE_COLORS = ["", "accent", "red", "green", "blue", "yellow", "magenta"];

export const KIND_LABEL: Record<Kind, string> = {
  nota: tr("Nota"),
  tareas: tr("Tareas"),
  titulo: tr("Título"),
  enlace: tr("Enlace"),
  imagen: tr("Imagen"),
  modelo: tr("Modelo 3D"),
  captura: tr("Captura"),
  columna: tr("Columna"),
  tablero: tr("Tablero"),
  color: "Color",
  boceto: tr("Boceto"),
};

/** A new card of a kind, centred on (x, y). */
export function newItem(kind: Kind, x: number, y: number, extra: Partial<Item> = {}): Item {
  const size: Partial<Record<Kind, [number, number | undefined]>> = {
    nota: [240, undefined],
    tareas: [260, undefined],
    titulo: [420, undefined],
    enlace: [280, undefined],
    columna: [280, undefined],
    tablero: [200, undefined],
    color: [160, undefined],
    boceto: [360, 260],
    imagen: [260, 260],
    modelo: [260, 290],
    captura: [400, 250],
  };
  const [w, h] = size[kind] ?? [240, undefined];
  const item: Item = { id: uid(), kind, x: Math.round(x - w / 2), y: Math.round(y - (h ?? 60) / 2), w, h, ...extra };
  if (kind === "tareas" && !item.todos) item.todos = [{ id: uid(), text: "", done: false }];
  if (kind === "columna" && !item.children) item.children = [];
  if (kind === "color" && !item.text) item.text = "#e0a040";
  if (kind === "boceto" && !item.strokes) item.strokes = [];
  return item;
}

/** Every board below `id` (to delete them with their card). */
export function subBoards(d: Data, id: string): string[] {
  const out: string[] = [];
  const walk = (b: string) => {
    for (const it of d.boards[b]?.items ?? []) {
      if (it.kind === "tablero" && it.board && !out.includes(it.board)) {
        out.push(it.board);
        walk(it.board);
      }
    }
  };
  walk(id);
  return out;
}

/** Text a card can be found by. */
export function searchText(it: Item): string {
  return [it.text, it.title, it.url, ...(it.todos ?? []).map((t) => t.text)].filter(Boolean).join(" ").toLowerCase();
}

/** Plain text and a little Markdown (# heading, - list, [ ] task, **bold**, *italic*, `code`) as safe HTML. */
export function renderText(src: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = (s: string) =>
    esc(s)
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
      .replace(/(^|[^*])\*(?!\s)(.+?)\*/g, "$1<i>$2</i>")
      .replace(/`(.+?)`/g, "<code>$1</code>")
      .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
  const out: string[] = [];
  let list = false;
  for (const line of src.split("\n")) {
    const li = /^\s*[-*]\s+(.*)$/.exec(line);
    if (li && !list) {
      out.push("<ul>");
      list = true;
    }
    if (!li && list) {
      out.push("</ul>");
      list = false;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) out.push(`<h${h[1].length + 2}>${inline(h[2])}</h${h[1].length + 2}>`);
    else if (li) out.push(`<li>${inline(li[1])}</li>`);
    else if (line.trim() === "") out.push("<br>");
    else out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push("</ul>");
  return out.join("");
}

/** The cards as text for an agent: Markdown, in reading order, with images as paths it can open. */
export function cardsText(b: Board, ids: string[]): string {
  const byId = new Map(b.items.map((i) => [i.id, i]));
  const order = (xs: Item[]) => [...xs].sort((p, q) => p.y - q.y || p.x - q.x);
  const one = (it: Item, depth: number): string[] => {
    const pre = "  ".repeat(depth);
    switch (it.kind) {
      case "titulo":
        return [`${pre}# ${it.text ?? ""}`];
      case "nota":
        return (it.text ?? "").split("\n").map((l) => pre + l);
      case "tareas":
        return [
          `${pre}${it.title || tr("Tareas")}:`,
          ...(it.todos ?? []).filter((t) => t.text).map((t) => `${pre}- [${t.done ? "x" : " "}] ${t.text}`),
        ];
      case "columna":
        return [`${pre}## ${it.title || tr("Columna")}`, ...(it.children ?? []).flatMap((c) => (byId.get(c) ? one(byId.get(c)!, depth) : []))];
      case "enlace":
        return [`${pre}Enlace: ${it.title ? it.title + " " : ""}${it.url ?? ""}`];
      case "imagen":
      case "captura":
      case "modelo": {
        const dir = it.from === "pizarra" ? ".colmena/pizarra" : ".colmena/assets";
        const glb = it.glb ? ` (modelo 3D: ${it.glbFrom === "pizarra" ? ".colmena/pizarra" : ".colmena/assets"}/${it.glb})` : "";
        return [`${pre}[${it.kind}${it.title ? ": " + it.title : ""}] ${it.file ? dir + "/" + it.file : ""}${glb}`];
      }
      case "color":
        return [`${pre}Color ${it.title ?? ""} ${it.text ?? ""}`];
      case "tablero":
        return [`${pre}(tablero enlazado)`];
      case "boceto":
        return [`${pre}(un boceto a mano)`];
    }
  };
  const chosen = order(ids.map((id) => byId.get(id)).filter((i): i is Item => !!i));
  const parts = chosen.map((it) => one(it, 0).join("\n"));
  const label = (id: string) => {
    const it = byId.get(id);
    return it ? (it.title || it.text || it.kind).split("\n")[0].slice(0, 40) : id;
  };
  const inside = new Set(chosen.flatMap((i) => [i.id, ...(i.children ?? [])]));
  const lines = b.links.filter((l) => inside.has(l.from) && inside.has(l.to));
  if (lines.length) parts.push("Relaciones:\n" + lines.map((l) => `- «${label(l.from)}» → «${label(l.to)}»${l.label ? ` (${l.label})` : ""}`).join("\n"));
  return parts.join("\n\n").trim();
}

/** A note as a prompt for the image generator: plain text. */
export function promptText(src: string): string {
  return src
    .replace(/[#*`>]/g, "")
    .replace(/^\s*[-+]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function domain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
