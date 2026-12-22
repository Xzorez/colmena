import { tr } from "./idioma";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, Asset, CHAT, onSnapshot } from "./api";
import { CardBody, fileUrl, useFile } from "./pizarra/Cards";
import {
  applyOp, Board, cardsText, COLORS, Data, Op, promptText, emptyBoard, Item, Kind, KIND_LABEL, LINE_COLORS, Link, newItem, parseData, ROOT, searchText,
  subBoards, uid,
} from "./pizarra/model";
import "./Pizarra.css";

const Visor3D = lazy(() => import("./Visor3D"));

type Rect = { x: number; y: number; w: number; h: number };
type Drag =
  | { t: "pan"; sx: number; sy: number; vx: number; vy: number }
  | { t: "move"; ids: string[]; sx: number; sy: number; orig: Record<string, { x: number; y: number }>; before: Data; moved: boolean }
  | { t: "resize"; id: string; sx: number; sy: number; w: number; h: number; before: Data }
  | { t: "marquee"; sx: number; sy: number; x: number; y: number; add: boolean }
  | { t: "link"; from: string; x: number; y: number };

const TOOLS: [Kind, string][] = [
  ["nota", "▤"],
  ["tareas", "☑"],
  ["titulo", "T"],
  ["enlace", "↗"],
  ["columna", "▥"],
  ["tablero", "▦"],
  ["boceto", "✎"],
  ["color", "◐"],
];

const CLIP = "colmena-pizarra:";
const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);

/** Where the segment from the centre of `r` towards (px, py) leaves the rectangle. */
function edge(r: Rect, px: number, py: number) {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const dx = px - cx;
  const dy = py - cy;
  if (!dx && !dy) return { x: cx, y: cy };
  const t = Math.min(dx ? r.w / 2 / Math.abs(dx) : Infinity, dy ? r.h / 2 / Math.abs(dy) : Infinity);
  return { x: cx + dx * t, y: cy + dy * t };
}

function readImage(file: Blob): Promise<string> {
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => fail(r.error);
    r.readAsDataURL(file);
  });
}

function imageSize(url: string): Promise<{ w: number; h: number }> {
  return new Promise((ok) => {
    const img = new Image();
    img.onload = () => ok({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => ok({ w: 300, h: 300 });
    img.src = url;
  });
}

export default function Pizarra({ active }: { active: boolean }) {
  const [data, setDataState] = useState<Data | null>(null);
  const dataRef = useRef<Data | null>(null);
  const [project, setProject] = useState<string | null>(null);
  const [path, setPath] = useState<string[]>([ROOT]);
  const current = path[path.length - 1];
  const [selected, setSelected] = useState<string[]>([]);
  const [selLink, setSelLink] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [editingLink, setEditingLink] = useState<string | null>(null);
  const [geo, setGeo] = useState<Record<string, Rect>>({});
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [linking, setLinking] = useState<{ from: string; x: number; y: number } | null>(null);
  const [search, setSearch] = useState<string | null>(null);
  const [sidebar, setSidebar] = useState(true);
  const [gallery, setGallery] = useState<Asset[]>([]);
  const [viewer, setViewer] = useState<{ glb: string; from?: "galeria" | "pizarra" } | null>(null);
  const [news, setNews] = useState<{ board: string; name: string } | null>(null);
  const [send, setSend] = useState<string | null>(null);
  const [big, setBig] = useState<{ from: "galeria" | "pizarra" | undefined; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const space = useRef(false);
  const past = useRef<Data[]>([]);
  const future = useRef<Data[]>([]);
  const lastChange = useRef<{ key: string; at: number }>({ key: "", at: 0 });
  const loaded = useRef(false);

  // ------------------------------------------------------------ data and history

  const setData = (d: Data) => {
    dataRef.current = d;
    setDataState(d);
  };

  /** Applies a change. `key` groups quick changes to the same thing (typing) into one undo step. */
  const change = useCallback((next: Data, key?: string, history = true) => {
    const prev = dataRef.current;
    if (prev && history) {
      const now = Date.now();
      const grouped = key && lastChange.current.key === key && now - lastChange.current.at < 1500;
      if (!grouped) {
        past.current.push(prev);
        if (past.current.length > 150) past.current.shift();
        future.current = [];
      }
      lastChange.current = { key: key ?? "", at: now };
    }
    setData(next);
  }, []);

  const editBoard = useCallback(
    (fn: (b: Board) => Board, key?: string, history = true, boardId?: string) => {
      const d = dataRef.current;
      if (!d) return;
      const id = boardId ?? current;
      change({ ...d, boards: { ...d.boards, [id]: fn(d.boards[id]) } }, key, history);
    },
    [change, current],
  );

  const undo = () => {
    const prev = past.current.pop();
    if (!prev || !dataRef.current) return;
    future.current.push(dataRef.current);
    lastChange.current = { key: "", at: 0 };
    setData(prev);
  };
  const redo = () => {
    const next = future.current.pop();
    if (!next || !dataRef.current) return;
    past.current.push(dataRef.current);
    setData(next);
  };

  const load = useCallback(async () => {
    try {
      const s = await api.snapshot();
      setProject(s.project);
      if (!s.project) return;
      loaded.current = false;
      setData(parseData(await api.pizarraRead()));
      past.current = [];
      future.current = [];
      setPath([ROOT]);
      setSelected([]);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    load();
    const refresh = () => api.assetsList().then(setGallery).catch(() => {});
    refresh();
    let proj: string | null = null;
    const un = onSnapshot((s) => {
      if (proj !== null && s.project !== proj) load();
      proj = s.project;
      refresh();
    });
    return () => {
      un.then((f) => f());
    };
  }, [load]);

  // Boards Claude builds with colmena-pizarra arrive while the tab is open: add them (undoable).
  useEffect(() => {
    const un = listen<Op>("pizarra-op", (e) => {
      if (!dataRef.current) return;
      change(applyOp(dataRef.current, e.payload));
      const created = Object.entries(e.payload.boards).find(([, b]) => b.name);
      if (created) setNews({ board: created[0], name: created[1].name! });
    });
    return () => {
      un.then((f) => f());
    };
  }, [change]);

  // Images and models asked for from a note: when they reach the gallery, put them next to it, joined.
  useEffect(() => {
    const d = dataRef.current;
    if (!d || !gallery.length) return;
    let next = d;
    for (const [bid, b] of Object.entries(d.boards)) {
      for (const it of b.items) {
        const a = it.generating && gallery.find((g) => g.etiqueta === it.generating);
        if (!a) continue;
        const card = fromAsset(a, { x: 0, y: 0 })[0];
        const placed = { ...card, x: it.x + it.w + 80, y: it.y };
        const nb = next.boards[bid];
        next = {
          ...next,
          boards: {
            ...next.boards,
            [bid]: {
              ...nb,
              items: [...nb.items.map((x) => (x.id === it.id ? { ...x, generating: undefined, genKind: undefined } : x)), placed],
              links: [...nb.links, { id: uid(), from: it.id, to: placed.id }],
            },
          },
        };
      }
    }
    if (next !== d) change(next);
  }, [gallery, change]);

  const generate = (it: Item, kind: "imagen" | "3d") => {
    const prompt = promptText(it.text ?? "");
    if (!prompt) return setError(tr("Escribe en la nota qué quieres generar."));
    const tag = `pz-${uid()}`;
    api
      .assetGenerate({ kind, prompt, path: "", opts: kind === "imagen" ? ["--tam", "1024x1024"] : ["--caras", "6000"], tag })
      .then(() => updateItem(it.id, { generating: tag, genKind: kind }))
      .catch((e) => setError(String(e)));
  };

  // Autosave, a moment after the last change.
  useEffect(() => {
    if (!data) return;
    if (!loaded.current) {
      loaded.current = true;
      return;
    }
    const t = setTimeout(() => api.pizarraWrite(JSON.stringify(data)).catch((e) => setError(String(e))), 500);
    return () => clearTimeout(t);
  }, [data]);

  const board = data?.boards[current];
  const byId = useMemo(() => new Map((board?.items ?? []).map((i) => [i.id, i])), [board]);
  const view = board?.view ?? { x: 0, y: 0, z: 1 };

  // ------------------------------------------------------------ geometry

  const toWorld = (cx: number, cy: number) => {
    const r = stage.current!.getBoundingClientRect();
    return { x: (cx - r.left - view.x) / view.z, y: (cy - r.top - view.y) / view.z };
  };
  const center = () => {
    const r = stage.current!.getBoundingClientRect();
    return toWorld(r.left + r.width / 2, r.top + r.height / 2);
  };
  /** The place nearest the middle of the screen where a w×h card overlaps nothing (as a centre point). */
  const freeSpot = (w = 260, h = 160) => {
    const c = center();
    const rects = Object.entries(geo).filter(([id]) => !byId.get(id)?.parent).map(([, r]) => r);
    const free = (x: number, y: number) =>
      rects.every((r) => x - w / 2 > r.x + r.w + 16 || x + w / 2 < r.x - 16 || y - h / 2 > r.y + r.h + 16 || y + h / 2 < r.y - 16);
    for (let ring = 0; ring < 25; ring++)
      for (let k = 0; k < Math.max(1, ring * 8); k++) {
        const a = (k / Math.max(1, ring * 8)) * Math.PI * 2;
        const x = c.x + Math.cos(a) * ring * 60;
        const y = c.y + Math.sin(a) * ring * 45;
        if (free(x, y)) return { x, y };
      }
    return c;
  };

  // Lines need the real size of every card (notes grow with their text): measure after drawing.
  const measure = useCallback(() => {
    const st = stage.current;
    const d = dataRef.current;
    if (!active || !st || !world.current || !d) return;
    const v = d.boards[current]?.view ?? { x: 0, y: 0, z: 1 };
    const s = st.getBoundingClientRect();
    const next: Record<string, Rect> = {};
    world.current.querySelectorAll<HTMLElement>("[data-id]").forEach((el) => {
      const r = el.getBoundingClientRect();
      next[el.dataset.id!] = {
        x: (r.left - s.left - v.x) / v.z,
        y: (r.top - s.top - v.y) / v.z,
        w: r.width / v.z,
        h: r.height / v.z,
      };
    });
    setGeo((old) => {
      const same =
        Object.keys(old).length === Object.keys(next).length &&
        Object.entries(next).every(([k, r]) => {
          const o = old[k];
          return o && Math.abs(o.x - r.x) < 0.5 && Math.abs(o.y - r.y) < 0.5 && Math.abs(o.w - r.w) < 0.5 && Math.abs(o.h - r.h) < 0.5;
        });
      return same ? old : next;
    });
  }, [current, active]);

  useLayoutEffect(measure);
  useEffect(() => {
    if (!world.current) return;
    const ro = new ResizeObserver(() => measure());
    world.current.querySelectorAll("[data-id]").forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  });

  // ------------------------------------------------------------ editing cards

  const updateItem = useCallback(
    (id: string, patch: Partial<Item>, key?: string) => {
      const d = dataRef.current;
      if (!d) return;
      const it = d.boards[current].items.find((i) => i.id === id);
      let boards = {
        ...d.boards,
        [current]: { ...d.boards[current], items: d.boards[current].items.map((i) => (i.id === id ? { ...i, ...patch } : i)) },
      };
      // A board card's name is the name of its board.
      if (it?.kind === "tablero" && it.board && patch.title !== undefined) {
        boards = { ...boards, [it.board]: { ...boards[it.board], name: patch.title } };
      }
      change({ ...d, boards }, key ?? `item:${id}`);
    },
    [change, current],
  );

  const addItems = (items: Item[], extraBoards: Record<string, Board> = {}, links: Link[] = []) => {
    const d = dataRef.current!;
    change({
      ...d,
      boards: {
        ...d.boards,
        ...extraBoards,
        [current]: { ...d.boards[current], items: [...d.boards[current].items, ...items], links: [...d.boards[current].links, ...links] },
      },
    });
    setSelected(items.filter((i) => !i.parent).map((i) => i.id));
    setSelLink(null);
  };

  const create = (kind: Kind, at?: { x: number; y: number }, intoColumn?: string) => {
    const p = at ?? freeSpot(kind === "titulo" ? 420 : 260, kind === "boceto" ? 260 : 120);
    const extra: Record<string, Board> = {};
    const it = newItem(kind, p.x, p.y);
    if (kind === "tablero") {
      it.board = uid();
      extra[it.board] = emptyBoard(tr("Tablero nuevo"));
    }
    if (intoColumn) {
      addToColumn([it], intoColumn, extra);
    } else {
      addItems([it], extra);
    }
    if (["nota", "tareas", "titulo", "enlace", "tablero"].includes(kind)) setEditing(it.id);
  };

  const addToColumn = (items: Item[], col: string, extra: Record<string, Board> = {}) => {
    const d = dataRef.current!;
    const b = d.boards[current];
    const ids = items.map((i) => i.id);
    change({
      ...d,
      boards: {
        ...d.boards,
        ...extra,
        [current]: {
          ...b,
          items: [
            ...b.items.map((i) => (i.id === col ? { ...i, children: [...(i.children ?? []), ...ids] } : i)),
            ...items.map((i) => ({ ...i, parent: col })),
          ],
        },
      },
    });
  };

  /** Cards to add for a gallery entry (a capture set gives one card per screenshot, or just `shot`). */
  const fromAsset = (a: Asset, at: { x: number; y: number }, shot?: string): Item[] => {
    if (a.tipo === "imagen") return [newItem("imagen", at.x, at.y, { file: a.archivo, from: "galeria", title: a.ruta })];
    if (a.tipo === "3d")
      return [newItem("modelo", at.x, at.y, { file: a.concepto ?? a.vista, glb: a.archivo, title: a.ruta })];
    const shots = shot ? [shot] : a.capturas ?? [a.archivo];
    return shots.map((s, k) => newItem("captura", at.x + k * 420, at.y, { file: s, from: "galeria", title: a.prompt }));
  };

  const addImage = async (dataUrl: string, at?: { x: number; y: number }, intoColumn?: string) => {
    try {
      const name = await api.pizarraImage(dataUrl);
      const { w, h } = await imageSize(dataUrl);
      const k = Math.min(1, 360 / Math.max(w, h));
      const p = at ?? freeSpot(Math.round(w * k), Math.round(h * k));
      const it = newItem("imagen", p.x, p.y, { file: name, from: "pizarra", w: Math.round(w * k), h: Math.round(h * k) });
      if (intoColumn) addToColumn([it], intoColumn);
      else addItems([it]);
    } catch (e) {
      setError(String(e));
    }
  };

  /** Deletes cards with what hangs from them: column contents, sub-boards, lines. */
  const remove = (ids: string[]) => {
    const d = dataRef.current!;
    const b = d.boards[current];
    const all = new Set(ids);
    for (const id of ids) for (const c of byId.get(id)?.children ?? []) all.add(c);
    const boardsGone = new Set<string>();
    for (const id of all) {
      const it = byId.get(id);
      if (it?.kind === "tablero" && it.board) [it.board, ...subBoards(d, it.board)].forEach((x) => boardsGone.add(x));
    }
    const boards = Object.fromEntries(Object.entries(d.boards).filter(([k]) => !boardsGone.has(k)));
    boards[current] = {
      ...b,
      items: b.items
        .filter((i) => !all.has(i.id))
        .map((i) => (i.children ? { ...i, children: i.children.filter((c) => !all.has(c)) } : i)),
      links: b.links.filter((l) => !all.has(l.from) && !all.has(l.to)),
    };
    change({ ...d, boards });
    setSelected([]);
  };

  /** The cards with everything they contain, ready to be copied (new ids, offset). */
  const cloneCards = (ids: string[], dx: number, dy: number) => {
    const d = dataRef.current!;
    const b = d.boards[current];
    const map = new Map<string, string>();
    const all = new Set(ids);
    for (const id of ids) for (const c of byId.get(id)?.children ?? []) all.add(c);
    for (const id of all) map.set(id, uid());
    const items = b.items
      .filter((i) => all.has(i.id))
      .map((i) => ({
        ...i,
        id: map.get(i.id)!,
        x: i.x + dx,
        y: i.y + dy,
        parent: i.parent ? map.get(i.parent) : undefined,
        children: i.children?.map((c) => map.get(c)!).filter(Boolean),
      }))
      .map((i) => (i.parent === undefined ? { ...i, parent: undefined } : i));
    // Cards copied out of a column they were in become free cards.
    for (const i of items) if (i.parent === undefined && b.items.find((x) => map.get(x.id) === i.id)?.parent) {
      const g = geo[[...map.entries()].find(([, v]) => v === i.id)![0]];
      if (g) Object.assign(i, { x: g.x + dx, y: g.y + dy });
    }
    const links = b.links.filter((l) => all.has(l.from) && all.has(l.to)).map((l) => ({ ...l, id: uid(), from: map.get(l.from)!, to: map.get(l.to)! }));
    return { items, links };
  };

  const copy = () => {
    if (!selected.length) return;
    const clip = cloneCards(selected, 0, 0);
    navigator.clipboard?.writeText(CLIP + JSON.stringify(clip)).catch(() => {});
    localClip.current = clip;
  };
  const localClip = useRef<{ items: Item[]; links: Link[] } | null>(null);

  const pasteCards = (clip: { items: Item[]; links: Link[] }) => {
    const c = center();
    const free = clip.items.filter((i) => !i.parent);
    const minX = Math.min(...free.map((i) => i.x));
    const minY = Math.min(...free.map((i) => i.y));
    const map = new Map(clip.items.map((i) => [i.id, uid()]));
    const items = clip.items.map((i) => ({
      ...i,
      id: map.get(i.id)!,
      x: i.parent ? i.x : i.x - minX + c.x - 100,
      y: i.parent ? i.y : i.y - minY + c.y - 60,
      parent: i.parent ? map.get(i.parent) : undefined,
      children: i.children?.map((x) => map.get(x)!),
    }));
    // Pasted board cards get their own empty board: the original keeps its contents.
    const extra: Record<string, Board> = {};
    for (const i of items) if (i.kind === "tablero") {
      const name = (i.board && dataRef.current!.boards[i.board]?.name) || tr("Tablero");
      i.board = uid();
      extra[i.board] = emptyBoard(name);
    }
    addItems(items, extra, clip.links.map((l) => ({ ...l, id: uid(), from: map.get(l.from)!, to: map.get(l.to)! })));
  };

  const duplicate = () => {
    if (!selected.length) return;
    const { items, links } = cloneCards(selected, 30, 30);
    const extra: Record<string, Board> = {};
    for (const i of items) if (i.kind === "tablero") {
      const name = (i.board && dataRef.current!.boards[i.board]?.name) || tr("Tablero");
      i.board = uid();
      extra[i.board] = emptyBoard(tr("{0} (copia)", name));
    }
    addItems(items, extra, links);
  };

  // ------------------------------------------------------------ navigation

  const parents = useMemo(() => {
    const p: Record<string, string> = {};
    for (const [bid, b] of Object.entries(data?.boards ?? {}))
      for (const it of b.items) if (it.kind === "tablero" && it.board) p[it.board] = bid;
    return p;
  }, [data]);

  const pathTo = (bid: string) => {
    const out = [bid];
    while (out[0] !== ROOT && parents[out[0]]) out.unshift(parents[out[0]]);
    return out[0] === ROOT ? out : [ROOT, bid];
  };

  const openBoard = (bid: string) => {
    setPath(pathTo(bid));
    setSelected([]);
    setSelLink(null);
    setEditing(null);
  };

  const setView = (v: { x: number; y: number; z: number }) => editBoard((b) => ({ ...b, view: v }), undefined, false);

  const fit = () => {
    const free = (board?.items ?? []).filter((i) => !i.parent).map((i) => geo[i.id] ?? { x: i.x, y: i.y, w: i.w, h: i.h ?? 100 });
    if (!free.length || !stage.current) return setView({ x: 80, y: 80, z: 1 });
    const minX = Math.min(...free.map((r) => r.x));
    const minY = Math.min(...free.map((r) => r.y));
    const maxX = Math.max(...free.map((r) => r.x + r.w));
    const maxY = Math.max(...free.map((r) => r.y + r.h));
    const s = stage.current.getBoundingClientRect();
    const z = Math.min(1.5, Math.max(0.15, Math.min((s.width - 120) / (maxX - minX || 1), (s.height - 120) / (maxY - minY || 1))));
    setView({ x: (s.width - (maxX - minX) * z) / 2 - minX * z, y: (s.height - (maxY - minY) * z) / 2 - minY * z, z });
  };

  // Frame the whole board once its cards are measured (boards Claude builds are bigger than the screen).
  const fitNext = useRef(false);
  useEffect(() => {
    if (fitNext.current && Object.keys(geo).length) {
      fitNext.current = false;
      fit();
    }
  });

  const focusOn = (bid: string, id: string) => {
    const d = dataRef.current!;
    const it = d.boards[bid].items.find((i) => i.id === id);
    if (!it || !stage.current) return;
    const s = stage.current.getBoundingClientRect();
    const root = it.parent ? d.boards[bid].items.find((i) => i.id === it.parent) ?? it : it;
    const z = d.boards[bid].view.z;
    editBoard((b) => ({ ...b, view: { z, x: s.width / 2 - (root.x + root.w / 2) * z, y: s.height / 2 - (root.y + 80) * z } }), undefined, false, bid);
    setPath(pathTo(bid));
    setSelected([id]);
  };

  // ------------------------------------------------------------ mouse

  const startMove = (e: React.MouseEvent, it: Item) => {
    if (e.button !== 0 || editing === it.id || space.current) return;
    e.stopPropagation();
    setSelLink(null);
    let ids = selected;
    if (e.shiftKey) {
      ids = selected.includes(it.id) ? selected.filter((x) => x !== it.id) : [...selected, it.id];
      setSelected(ids);
      return;
    }
    if (!selected.includes(it.id)) ids = [it.id];
    setSelected(ids);
    if (editing && editing !== it.id) setEditing(null);
    const w = toWorld(e.clientX, e.clientY);
    const orig: Record<string, { x: number; y: number }> = {};
    for (const id of ids) {
      const x = byId.get(id);
      if (x) orig[id] = x.parent ? { x: geo[id]?.x ?? x.x, y: geo[id]?.y ?? x.y } : { x: x.x, y: x.y };
    }
    drag.current = { t: "move", ids, sx: w.x, sy: w.y, orig, before: dataRef.current!, moved: false };
  };

  const startResize = (e: React.MouseEvent, it: Item) => {
    e.stopPropagation();
    const w = toWorld(e.clientX, e.clientY);
    drag.current = { t: "resize", id: it.id, sx: w.x, sy: w.y, w: it.w, h: it.h ?? geo[it.id]?.h ?? 100, before: dataRef.current! };
  };

  const startLink = (e: React.MouseEvent, it: Item) => {
    e.stopPropagation();
    const w = toWorld(e.clientX, e.clientY);
    drag.current = { t: "link", from: it.id, x: w.x, y: w.y };
    setLinking({ from: it.id, x: w.x, y: w.y });
  };

  const onStageDown = (e: React.MouseEvent) => {
    if (e.button === 1 || (e.button === 0 && space.current)) {
      e.preventDefault();
      drag.current = { t: "pan", sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
      return;
    }
    if (e.button !== 0) return;
    setEditing(null);
    setEditingLink(null);
    setSelLink(null);
    if (!e.shiftKey) setSelected([]);
    const w = toWorld(e.clientX, e.clientY);
    drag.current = { t: "marquee", sx: w.x, sy: w.y, x: w.x, y: w.y, add: e.shiftKey };
  };

  const dropTarget = (cx: number, cy: number, ignore: string[]): { column: string } | { board: string } | null => {
    const els = document.elementsFromPoint(cx, cy) as HTMLElement[];
    for (const el of els) {
      const card = el.closest<HTMLElement>("[data-id]");
      if (!card || ignore.includes(card.dataset.id!)) continue;
      const col = el.closest<HTMLElement>("[data-column]");
      if (col && !ignore.includes(col.dataset.column!)) return { column: col.dataset.column! };
      const it = byId.get(card.dataset.id!);
      if (it?.kind === "columna" && !ignore.includes(it.id)) return { column: it.id };
      if (it?.kind === "tablero" && it.board) return { board: it.board };
      return null;
    }
    return null;
  };

  useEffect(() => {
    const move = (e: MouseEvent) => {
      const g = drag.current;
      if (!g) return;
      if (g.t === "pan") {
        setView({ ...view, x: g.vx + e.clientX - g.sx, y: g.vy + e.clientY - g.sy });
        return;
      }
      const w = toWorld(e.clientX, e.clientY);
      if (g.t === "move") {
        const dx = w.x - g.sx;
        const dy = w.y - g.sy;
        if (!g.moved && Math.hypot(dx, dy) < 3) return;
        const d = dataRef.current!;
        const b = d.boards[current];
        let items = b.items;
        if (!g.moved) {
          // Lifting cards out of their column; the moved ones go on top of the rest.
          const lifted = new Set(g.ids.filter((id) => byId.get(id)?.parent));
          items = items.map((i) =>
            lifted.has(i.id) ? { ...i, parent: undefined, x: g.orig[i.id].x, y: g.orig[i.id].y } : i.children ? { ...i, children: i.children.filter((c) => !lifted.has(c)) } : i,
          );
          items = [...items.filter((i) => !g.ids.includes(i.id)), ...items.filter((i) => g.ids.includes(i.id))];
          g.moved = true;
        }
        items = items.map((i) => (g.ids.includes(i.id) ? { ...i, x: Math.round(g.orig[i.id].x + dx), y: Math.round(g.orig[i.id].y + dy) } : i));
        change({ ...d, boards: { ...d.boards, [current]: { ...b, items } } }, undefined, false);
      } else if (g.t === "resize") {
        const it = byId.get(g.id);
        if (!it) return;
        const fixed = it.h !== undefined;
        const nw = Math.max(120, Math.round(g.w + w.x - g.sx));
        let nh = fixed ? Math.max(80, Math.round(g.h + w.y - g.sy)) : undefined;
        if (fixed && (it.kind === "imagen" || it.kind === "captura") && !e.shiftKey) nh = Math.round((nw * g.h) / g.w);
        const d = dataRef.current!;
        const b = d.boards[current];
        change({ ...d, boards: { ...d.boards, [current]: { ...b, items: b.items.map((i) => (i.id === g.id ? { ...i, w: nw, h: nh } : i)) } } }, undefined, false);
      } else if (g.t === "marquee") {
        g.x = w.x;
        g.y = w.y;
        setMarquee({ x: Math.min(g.sx, w.x), y: Math.min(g.sy, w.y), w: Math.abs(w.x - g.sx), h: Math.abs(w.y - g.sy) });
      } else if (g.t === "link") {
        g.x = w.x;
        g.y = w.y;
        setLinking({ from: g.from, x: w.x, y: w.y });
      }
    };
    const up = (e: MouseEvent) => {
      const g = drag.current;
      drag.current = null;
      if (!g) return;
      if (g.t === "move" && g.moved) {
        // One undo step for the whole drag.
        past.current.push(g.before);
        future.current = [];
        const target = g.ids.length === 1 ? dropTarget(e.clientX, e.clientY, g.ids) : null;
        const it = byId.get(g.ids[0]);
        if (target && "column" in target && it && it.kind !== "columna") {
          const d = dataRef.current!;
          const b = d.boards[current];
          const col = b.items.find((i) => i.id === target.column)!;
          const kids = col.children ?? [];
          const y = toWorld(e.clientX, e.clientY).y;
          let at = kids.findIndex((k) => geo[k] && y < geo[k].y + geo[k].h / 2);
          if (at < 0) at = kids.length;
          const children = [...kids.slice(0, at), it.id, ...kids.slice(at)];
          change(
            {
              ...d,
              boards: {
                ...d.boards,
                [current]: { ...b, items: b.items.map((i) => (i.id === col.id ? { ...i, children } : i.id === it.id ? { ...i, parent: col.id } : i)) },
              },
            },
            undefined,
            false,
          );
        } else if (target && "board" in target && it) {
          // Dropped on a board card: the cards move into that board.
          const d = dataRef.current!;
          const b = d.boards[current];
          const all = new Set(g.ids);
          for (const id of g.ids) for (const c of byId.get(id)?.children ?? []) all.add(c);
          const moving = b.items.filter((i) => all.has(i.id));
          const dest = d.boards[target.board];
          const minX = Math.min(...moving.filter((i) => !i.parent).map((i) => i.x));
          const minY = Math.min(...moving.filter((i) => !i.parent).map((i) => i.y));
          const placed = moving.map((i) => (i.parent ? i : { ...i, x: i.x - minX + 40, y: i.y - minY + 40 }));
          change(
            {
              ...d,
              boards: {
                ...d.boards,
                [current]: { ...b, items: b.items.filter((i) => !all.has(i.id)), links: b.links.filter((l) => !all.has(l.from) && !all.has(l.to)) },
                [target.board]: { ...dest, items: [...dest.items, ...placed] },
              },
            },
            undefined,
            false,
          );
          setSelected([]);
        }
      } else if (g.t === "resize") {
        past.current.push(g.before);
        future.current = [];
      } else if (g.t === "marquee") {
        setMarquee(null);
        const r = { x: Math.min(g.sx, g.x), y: Math.min(g.sy, g.y), w: Math.abs(g.x - g.sx), h: Math.abs(g.y - g.sy) };
        if (r.w > 4 || r.h > 4) {
          const hit = (board?.items ?? [])
            .filter((i) => !i.parent)
            .filter((i) => {
              const q = geo[i.id];
              return q && q.x < r.x + r.w && q.x + q.w > r.x && q.y < r.y + r.h && q.y + q.h > r.y;
            })
            .map((i) => i.id);
          setSelected((s) => (g.add ? [...new Set([...s, ...hit])] : hit));
        }
      } else if (g.t === "link") {
        setLinking(null);
        const el = (document.elementsFromPoint(e.clientX, e.clientY) as HTMLElement[]).map((x) => x.closest<HTMLElement>("[data-id]")).find((x) => x && x.dataset.id !== g.from);
        const to = el?.dataset.id;
        if (to && !board?.links.some((l) => (l.from === g.from && l.to === to) || (l.from === to && l.to === g.from))) {
          const link: Link = { id: uid(), from: g.from, to };
          editBoard((b) => ({ ...b, links: [...b.links, link] }));
          setSelLink(link.id);
          setSelected([]);
        }
      }
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  });

  const onWheel = (e: React.WheelEvent) => {
    if ((e.target as HTMLElement).closest(".visor3d, .pz-scroll")) return;
    if (e.ctrlKey || e.metaKey) {
      const r = stage.current!.getBoundingClientRect();
      const cx = e.clientX - r.left;
      const cy = e.clientY - r.top;
      const z = Math.min(3, Math.max(0.1, view.z * Math.exp(-e.deltaY * 0.0015)));
      setView({ z, x: cx - ((cx - view.x) * z) / view.z, y: cy - ((cy - view.y) * z) / view.z });
    } else {
      setView({ ...view, x: view.x - (e.shiftKey ? e.deltaY : e.deltaX), y: view.y - (e.shiftKey ? 0 : e.deltaY) });
    }
  };

  // ------------------------------------------------------------ keyboard, paste and drop

  useEffect(() => {
    // Hidden behind the agents tab: the keys and the clipboard belong to the rest of Colmena.
    if (!active) return;
    const down = (e: KeyboardEvent) => {
      if (e.key === " " && !isTyping(e.target)) {
        space.current = true;
        e.preventDefault();
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setSearch((s) => s ?? "");
        return;
      }
      if (isTyping(e.target)) return;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
      } else if (mod && e.key.toLowerCase() === "d") {
        e.preventDefault();
        duplicate();
      } else if (mod && e.key.toLowerCase() === "c") {
        copy();
      } else if (mod && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSelected((board?.items ?? []).filter((i) => !i.parent).map((i) => i.id));
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (selLink) {
          editBoard((b) => ({ ...b, links: b.links.filter((l) => l.id !== selLink) }));
          setSelLink(null);
        } else if (selected.length) remove(selected);
      } else if (e.key === "Enter" && selected.length === 1) {
        e.preventDefault();
        setEditing(selected[0]);
      } else if (e.key === "Escape") {
        setSelected([]);
        setSelLink(null);
        setSearch(null);
      } else if (e.key === "Backspace" && path.length > 1) {
        setPath(path.slice(0, -1));
      }
    };
    const keyup = (e: KeyboardEvent) => {
      if (e.key === " ") space.current = false;
    };
    const paste = async (e: ClipboardEvent) => {
      if (isTyping(e.target) || !dataRef.current) return;
      const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
      if (files.length) {
        e.preventDefault();
        for (const f of files) await addImage(await readImage(f));
        return;
      }
      const text = e.clipboardData?.getData("text/plain") ?? "";
      if (!text.trim()) return;
      e.preventDefault();
      if (text.startsWith(CLIP)) {
        try {
          pasteCards(JSON.parse(text.slice(CLIP.length)));
        } catch {
          /* not ours after all */
        }
        return;
      }
      const c = freeSpot();
      if (/^https?:\/\/\S+$/.test(text.trim())) addItems([newItem("enlace", c.x, c.y, { url: text.trim() })]);
      else addItems([newItem("nota", c.x, c.y, { text })]);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", keyup);
    window.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", keyup);
      window.removeEventListener("paste", paste);
    };
  });

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    const at = toWorld(e.clientX, e.clientY);
    const col = (e.target as HTMLElement).closest<HTMLElement>("[data-column]")?.dataset.column;
    const raw = e.dataTransfer.getData("application/x-colmena");
    if (raw) {
      const p = JSON.parse(raw) as { nuevo?: Kind; asset?: Asset; shot?: string };
      if (p.nuevo) create(p.nuevo, at, col);
      else if (p.asset) {
        const items = fromAsset(p.asset, at, p.shot);
        if (col) addToColumn(items, col);
        else addItems(items);
      }
      return;
    }
    for (const f of [...e.dataTransfer.files].filter((f) => f.type.startsWith("image/"))) await addImage(await readImage(f), at, col);
  };

  // ------------------------------------------------------------ drawing

  if (error && !data)
    return (
      <div className="pz-empty">
        <p>{error}</p>
      </div>
    );
  if (!project)
    return (
      <div className="pz-empty">
        <p>{tr("Abre un proyecto en Colmena para usar su pizarra.")}</p>
      </div>
    );
  if (!data || !board) return null;

  const query = search?.trim().toLowerCase() ?? "";
  const results = query
    ? Object.entries(data.boards).flatMap(([bid, b]) =>
        b.items.filter((i) => searchText(i).includes(query)).map((i) => ({ bid, board: b.name, it: i })),
      )
    : [];
  const matches = new Set(results.filter((r) => r.bid === current).map((r) => r.it.id));

  const renderCard = (it: Item, inColumn = false) => (
    <div
      key={it.id}
      data-id={it.id}
      className={[
        "pz-card",
        `k-${it.kind}`,
        it.color ? `c-${it.color}` : "",
        selected.includes(it.id) ? "sel" : "",
        editing === it.id ? "editing" : "",
        inColumn ? "in-column" : "",
        query && !matches.has(it.id) ? "dim" : "",
        query && matches.has(it.id) ? "match" : "",
      ].join(" ")}
      style={inColumn ? undefined : { left: it.x, top: it.y, width: it.w, height: it.h }}
      onMouseDown={(e) => startMove(e, it)}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (["imagen", "captura", "modelo"].includes(it.kind)) return;
        setSelected([it.id]);
        setEditing(it.id);
      }}
    >
      <CardBody
        it={it}
        editing={editing === it.id}
        setEditing={(on) => setEditing(on ? it.id : null)}
        update={(patch) => updateItem(it.id, patch)}
        boards={data.boards}
        openBoard={openBoard}
        openModel={(glb, from) => setViewer({ glb, from })}
        openImage={(from, name) => setBig({ from, name })}
        renderChild={(id) => {
          const c = byId.get(id);
          return c ? renderCard(c, true) : null;
        }}
      />
      <div className="pz-handle" title={tr("Arrastra hasta otra tarjeta para unirlas")} onMouseDown={(e) => startLink(e, it)} />
      {!inColumn && it.kind !== "titulo" && <div className="pz-resize" onMouseDown={(e) => startResize(e, it)} />}
    </div>
  );

  const markerId = (c?: string) => `pz-arrow-${c || "def"}`;
  const lines = board.links.map((l) => {
    const a = geo[l.from];
    const b = geo[l.to];
    if (!a || !b) return null;
    const p = edge(a, b.x + b.w / 2, b.y + b.h / 2);
    const q = edge(b, a.x + a.w / 2, a.y + a.h / 2);
    const mx = (p.x + q.x) / 2;
    const my = (p.y + q.y) / 2;
    return { l, p, q, mx, my };
  });
  const tmp = linking && geo[linking.from] ? { p: edge(geo[linking.from], linking.x, linking.y), q: linking } : null;
  const one = selected.length === 1 ? byId.get(selected[0]) : undefined;
  const link = selLink ? board.links.find((l) => l.id === selLink) : undefined;
  const editLink = editingLink ? lines.find((x) => x?.l.id === editingLink) : undefined;

  return (
    <div className="pz-app">
      <header className="pz-top">
        <nav className="pz-crumbs">
          {path.map((bid, i) => (
            <span key={bid}>
              {i > 0 && <span className="muted"> / </span>}
              <button className={i === path.length - 1 ? "on" : ""} onClick={() => setPath(path.slice(0, i + 1))}>
                {i === 0 ? project.split("/").pop() : data.boards[bid]?.name ?? "?"}
              </button>
            </span>
          ))}
        </nav>
        <div className="spacer" />
        {one && !link && (
          <div className="pz-bar">
            {["nota", "tareas", "titulo", "columna", "tablero", "enlace"].includes(one.kind) &&
              COLORS.map(([c, name]) => (
                <button key={c} className={"pz-dot " + (c ? `c-${c}` : "c-none") + (one.color === c || (!one.color && !c) ? " on" : "")} title={name} onClick={() => updateItem(one.id, { color: c || undefined }, "color")} />
              ))}
            <button className="mini" onClick={() => setEditing(one.id)}>
              {one.kind === "tablero" ? tr("Renombrar") : tr("Editar")}
            </button>
            {one.kind === "nota" && !one.generating && (
              <>
                <button className="mini" title={tr("Dibuja lo que dice la nota y lo pone al lado")} onClick={() => generate(one, "imagen")}>
                  {tr("Generar imagen")}
                </button>
                <button className="mini" title={tr("Modela en 3D lo que dice la nota (2-3 min)")} onClick={() => generate(one, "3d")}>
                  {tr("Generar 3D")}
                </button>
              </>
            )}
            {one.kind !== "tablero" && (
              <button className="mini" onClick={() => setSend(cardsText(board, [one.id]))}>
                {tr("Repartir…")}
              </button>
            )}
            {one.kind === "tablero" && one.board && (
              <button className="mini" onClick={() => openBoard(one.board!)}>
                {tr("Abrir")}
              </button>
            )}
            <button className="mini ghost" onClick={() => remove([one.id])}>
              {tr("Borrar")}
            </button>
          </div>
        )}
        {selected.length > 1 && (
          <div className="pz-bar">
            <span className="muted small">{selected.length} {tr("tarjetas")}</span>
            <button className="mini" onClick={() => setSend(cardsText(board, selected))}>
              {tr("Repartir…")}
            </button>
            <button className="mini" onClick={duplicate}>
              {tr("Duplicar")}
            </button>
            <button className="mini ghost" onClick={() => remove(selected)}>
              {tr("Borrar")}
            </button>
          </div>
        )}
        {link && (
          <div className="pz-bar">
            <span className="muted small">{tr("Línea")}</span>
            {LINE_COLORS.map((c) => (
              <button key={c} className={"pz-dot " + (c ? `c-${c}` : "c-none") + ((link.color ?? "") === c ? " on" : "")} onClick={() => editBoard((b) => ({ ...b, links: b.links.map((x) => (x.id === link.id ? { ...x, color: c || undefined } : x)) }))} />
            ))}
            <button className="mini" onClick={() => editBoard((b) => ({ ...b, links: b.links.map((x) => (x.id === link.id ? { ...x, arrow: x.arrow === false } : x)) }))}>
              {link.arrow === false ? tr("Con flecha") : tr("Sin flecha")}
            </button>
            <button className="mini" onClick={() => editBoard((b) => ({ ...b, links: b.links.map((x) => (x.id === link.id ? { ...x, from: x.to, to: x.from } : x)) }))}>
              {tr("Invertir")}
            </button>
            <button className="mini" onClick={() => setEditingLink(link.id)}>
              {tr("Texto")}
            </button>
            <button className="mini ghost" onClick={() => (editBoard((b) => ({ ...b, links: b.links.filter((x) => x.id !== link.id) })), setSelLink(null))}>
              {tr("Borrar")}
            </button>
          </div>
        )}
        <div className="pz-zoom">
          <button className="mini ghost" onClick={undo} title={tr("Deshacer (Ctrl+Z)")}>
            ↶
          </button>
          <button className="mini ghost" onClick={redo} title={tr("Rehacer (Ctrl+Shift+Z)")}>
            ↷
          </button>
          <button className="mini ghost" onClick={() => setSearch(search === null ? "" : null)} title={tr("Buscar (Ctrl+F)")}>
            ⌕
          </button>
          <button className="mini ghost" onClick={fit} title={tr("Ver todo")}>
            {Math.round(view.z * 100)} %
          </button>
          <button className={"mini " + (sidebar ? "" : "ghost")} onClick={() => setSidebar(!sidebar)} title={tr("Mostrar u ocultar tus assets y capturas")}>
            Panel
          </button>
        </div>
      </header>

      <aside className="pz-tools">
        {TOOLS.map(([k, icon]) => (
          <button
            key={k}
            title={tr("{0} (clic o arrastra)", KIND_LABEL[k])}
            draggable
            onDragStart={(e) => e.dataTransfer.setData("application/x-colmena", JSON.stringify({ nuevo: k }))}
            onClick={() => create(k)}
          >
            <span>{icon}</span>
            <small>{KIND_LABEL[k]}</small>
          </button>
        ))}
        <label title={tr("Imagen desde un archivo")}>
          <span>▣</span>
          <small>{tr("Imagen")}</small>
          <input
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={async (e) => {
              for (const f of [...(e.target.files ?? [])]) await addImage(await readImage(f));
              e.target.value = "";
            }}
          />
        </label>
      </aside>

      <div
        className={"pz-stage" + (space.current ? " panning" : "")}
        ref={stage}
        onMouseDown={onStageDown}
        onWheel={onWheel}
        onDragOver={(e) => e.preventDefault()}
        onDrop={onDrop}
        onDoubleClick={(e) => {
          if (e.target !== stage.current && e.target !== world.current) return;
          create("nota", toWorld(e.clientX, e.clientY));
        }}
        style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${24 * view.z}px ${24 * view.z}px` }}
      >
        <div className="pz-world" ref={world} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}>
          <svg className="pz-lines">
            <defs>
              {LINE_COLORS.map((c) => (
                <marker key={c} id={markerId(c)} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" className={"pz-ink-" + (c || "def")} />
                </marker>
              ))}
            </defs>
            {lines.map(
              (x) =>
                x && (
                  <g
                    key={x.l.id}
                    className={"pz-line pz-ink-" + (x.l.color || "def") + (selLink === x.l.id ? " sel" : "")}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      setSelLink(x.l.id);
                      setSelected([]);
                    }}
                    onDoubleClick={(e) => (e.stopPropagation(), setEditingLink(x.l.id))}
                  >
                    <line x1={x.p.x} y1={x.p.y} x2={x.q.x} y2={x.q.y} className="hit" />
                    <line x1={x.p.x} y1={x.p.y} x2={x.q.x} y2={x.q.y} markerEnd={x.l.arrow === false ? undefined : `url(#${markerId(x.l.color)})`} />
                  </g>
                ),
            )}
            {tmp && <line className="pz-line-tmp" x1={tmp.p.x} y1={tmp.p.y} x2={tmp.q.x} y2={tmp.q.y} />}
          </svg>
          {lines.map(
            (x) =>
              x &&
              x.l.label &&
              editingLink !== x.l.id && (
                <div
                  key={x.l.id}
                  className="pz-label"
                  style={{ left: x.mx, top: x.my }}
                  onMouseDown={(e) => (e.stopPropagation(), setSelLink(x.l.id), setSelected([]))}
                  onDoubleClick={(e) => (e.stopPropagation(), setEditingLink(x.l.id))}
                >
                  {x.l.label}
                </div>
              ),
          )}
          {editLink && (
            <input
              className="pz-label pz-label-edit"
              style={{ left: editLink.mx, top: editLink.my }}
              autoFocus
              placeholder={tr("Texto de la línea")}
              defaultValue={editLink.l.label ?? ""}
              onMouseDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter" || e.key === "Escape") (e.target as HTMLInputElement).blur();
              }}
              onBlur={(e) => {
                const label = e.target.value.trim() || undefined;
                editBoard((b) => ({ ...b, links: b.links.map((l) => (l.id === editLink.l.id ? { ...l, label } : l)) }));
                setEditingLink(null);
              }}
            />
          )}
          {board.items.filter((i) => !i.parent).map((it) => renderCard(it))}
          {marquee && <div className="pz-marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
        </div>
        {board.items.length === 0 && (
          <div className="pz-hint">
            <b>{board.name}</b>
            <p>
              {tr("Doble clic para escribir una nota · arrastra herramientas desde la izquierda · arrastra imágenes, modelos y capturas desde la galería · Ctrl+V pega imágenes, enlaces y texto · une tarjetas arrastrando el punto de su borde")}
            </p>
            <p className="muted small">{tr("Rueda: desplazar · Ctrl+rueda: zoom · espacio o botón central + arrastrar: mover el lienzo")}</p>
          </div>
        )}
      </div>

      {sidebar && <GallerySide list={gallery} add={(a, shot) => addItems(fromAsset(a, freeSpot(a.tipo === "captura" ? 400 : 260, 260), shot))} />}

      {search !== null && (
        <div className="pz-search island">
          <input
            autoFocus
            placeholder={tr("Buscar en todos los tableros…")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setSearch(null);
              if (e.key === "Enter" && results[0]) focusOn(results[0].bid, results[0].it.id);
            }}
          />
          {query && (
            <ul className="pz-scroll">
              {results.length === 0 && <li className="muted small">{tr("Nada")}</li>}
              {results.slice(0, 40).map((r) => (
                <li key={r.it.id} onClick={() => focusOn(r.bid, r.it.id)}>
                  <span className="muted small">{r.board} · {KIND_LABEL[r.it.kind]}</span>
                  <span>{searchText(r.it).slice(0, 80)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {viewer && <ModelViewer glb={viewer.glb} from={viewer.from} onClose={() => setViewer(null)} />}
      {send !== null && (
        <div className="pz-overlay" onMouseDown={() => setSend(null)}>
          <div className="pz-send island" onMouseDown={(e) => e.stopPropagation()}>
            <h3>{tr("Repartir al equipo")}</h3>
            <p className="muted small">
              {tr("Esto es lo que verán, sacado de las tarjetas. Retócalo si quieres: el orquestador lo divide en tareas y el equipo se pone con ellas.")}
            </p>
            <textarea value={send} onChange={(e) => setSend(e.target.value)} rows={14} onKeyDown={(e) => e.stopPropagation()} />
            <div className="row">
              <button
                className="ghost"
                title={tr("Lo escribe en el chat del orquestador, sin enviarlo, para que lo comentéis antes")}
                onClick={() => {
                  api.ptyWrite(CHAT, "\x1b[200~" + tr("Ideas de la pizarra:\n\n") + send + "\x1b[201~").catch((e) => setError(String(e)));
                  setSend(null);
                }}
              >
                {tr("Hablarlo con el orquestador")}
              </button>
              <div className="spacer" />
              <button className="ghost" onClick={() => setSend(null)}>
                {tr("Cancelar")}
              </button>
              <button
                className="primary"
                disabled={!send.trim()}
                onClick={() => {
                  api
                    .plan(tr("Desde la pizarra del usuario:\n\n") + send.trim(), null)
                    .then(() => setNews(null))
                    .catch((e) => setError(String(e)));
                  setSend(null);
                }}
              >
                {tr("Repartir")}
              </button>
            </div>
          </div>
        </div>
      )}
      {news && (
        <div className="pz-news island">
          <span>
            {tr("Claude ha montado")} <b>«{news.name}»</b>
          </span>
          <button
            className="mini"
            onClick={() => {
              fitNext.current = true;
              openBoard(news.board);
              setNews(null);
            }}
          >
            {tr("Abrir")}
          </button>
          <button className="mini ghost" onClick={() => setNews(null)}>
            ×
          </button>
        </div>
      )}
      {big && <BigImage from={big.from} name={big.name} onClose={() => setBig(null)} />}
      {error && (
        <div className="toast" onClick={() => setError(null)}>
          {error} <span>×</span>
        </div>
      )}
    </div>
  );
}

function GallerySide({ list, add }: { list: Asset[]; add: (a: Asset, shot?: string) => void }) {
  const [tab, setTab] = useState<"assets" | "capturas">("assets");
  const shown = list.filter((a) => (tab === "capturas" ? a.tipo === "captura" : a.tipo !== "captura"));
  return (
    <aside className="pz-side">
      <div className="seg">
        <button className={tab === "assets" ? "on" : ""} onClick={() => setTab("assets")}>
          Assets
        </button>
        <button className={tab === "capturas" ? "on" : ""} onClick={() => setTab("capturas")}>
          {tr("Capturas")}
        </button>
      </div>
      <p className="muted small">{tr("Arrastra al lienzo o haz clic para añadir.")}</p>
      <div className="pz-side-list pz-scroll">
        {shown.length === 0 && <p className="muted small">{tr("Nada todavía. Genera assets o capturas desde la Galería de Colmena.")}</p>}
        {shown.map((a) =>
          a.tipo === "captura" ? (
            (a.capturas ?? [a.archivo]).map((s) => <SideThumb key={s} a={a} name={s} add={() => add(a, s)} shot={s} />)
          ) : (
            <SideThumb key={a.id} a={a} name={a.tipo === "3d" ? a.concepto ?? a.vista : a.archivo} add={() => add(a)} />
          ),
        )}
      </div>
    </aside>
  );
}

function SideThumb({ a, name, add, shot }: { a: Asset; name?: string; add: () => void; shot?: string }) {
  const url = useFile("galeria", name);
  return (
    <div
      className="pz-side-item"
      draggable
      onDragStart={(e) => e.dataTransfer.setData("application/x-colmena", JSON.stringify({ asset: a, shot }))}
      onClick={add}
      title={a.prompt}
    >
      <div className="pz-side-img">{url ? <img src={url} draggable={false} /> : null}</div>
      <span className="small">{a.tipo === "3d" ? "3D · " : ""}{a.ruta || a.prompt}</span>
    </div>
  );
}

function ModelViewer({ glb, from, onClose }: { glb: string; from?: "galeria" | "pizarra"; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    fileUrl(from ?? "galeria", glb).then(setUrl).catch(() => setUrl(null));
  }, [glb, from]);
  return (
    <div className="pz-overlay" onMouseDown={onClose}>
      <div className="pz-viewer island" onMouseDown={(e) => e.stopPropagation()}>
        <div className="row">
          <b>{glb}</b>
          <span className="muted small">{tr("Arrastra para girar · rueda para acercar")}</span>
          <div className="spacer" />
          <button className="mini" onClick={onClose}>
            {tr("Cerrar")}
          </button>
        </div>
        <Suspense fallback={<p className="muted">{tr("Cargando visor…")}</p>}>{url ? <Visor3D url={url} menu /> : <p className="muted">{tr("Cargando modelo…")}</p>}</Suspense>
      </div>
    </div>
  );
}

function BigImage({ from, name, onClose }: { from: "galeria" | "pizarra" | undefined; name: string; onClose: () => void }) {
  const url = useFile(from, name);
  return (
    <div className="pz-overlay" onMouseDown={onClose}>
      {url && <img className="pz-big" src={url} />}
    </div>
  );
}
