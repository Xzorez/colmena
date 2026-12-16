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
  /** Model of a 3D card (gallery file). */
  glb?: string;
  /** Cards stacked in a column, top to bottom. */
  children?: string[];
  /** The column holding this card. */
  parent?: string;
  /** The board a board card opens. */
  board?: string;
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

export const uid = () => Math.random().toString(36).slice(2, 10);

export const emptyBoard = (name: string): Board => ({ name, items: [], links: [], view: { x: 80, y: 80, z: 1 } });

export function emptyData(): Data {
  return { version: 1, boards: { [ROOT]: emptyBoard("Inicio") } };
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
  ["", "Normal"],
  ["yellow", "Amarillo"],
  ["orange", "Naranja"],
  ["red", "Rojo"],
  ["magenta", "Rosa"],
  ["blue", "Azul"],
  ["cyan", "Cian"],
  ["green", "Verde"],
];

export const LINE_COLORS = ["", "accent", "red", "green", "blue", "yellow", "magenta"];

export const KIND_LABEL: Record<Kind, string> = {
  nota: "Nota",
  tareas: "Tareas",
  titulo: "Título",
  enlace: "Enlace",
  imagen: "Imagen",
  modelo: "Modelo 3D",
  captura: "Captura",
  columna: "Columna",
  tablero: "Tablero",
  color: "Color",
  boceto: "Boceto",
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

export function domain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
