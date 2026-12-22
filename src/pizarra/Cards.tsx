import { tr } from "../idioma";
import { ReactNode, useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api } from "../api";
import { Board, domain, Item, renderText, uid } from "./model";

const files = new Map<string, Promise<string>>();
/** A gallery or whiteboard file as a data URL (cached). */
export function fileUrl(from: "galeria" | "pizarra" | undefined, name: string): Promise<string> {
  const key = `${from}:${name}`;
  if (!files.has(key)) {
    const p = from === "pizarra" ? api.pizarraFile(name) : api.assetData(name);
    p.catch(() => files.delete(key));
    files.set(key, p);
  }
  return files.get(key)!;
}

export function useFile(from: "galeria" | "pizarra" | undefined, name?: string) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (name) fileUrl(from, name).then(setUrl).catch(() => setUrl(null));
  }, [from, name]);
  return url;
}

export interface CardProps {
  it: Item;
  editing: boolean;
  setEditing: (on: boolean) => void;
  /** Changes the card. Live changes (typing, drawing) are saved but join the next undo step. */
  update: (patch: Partial<Item>) => void;
  boards: Record<string, Board>;
  openBoard: (id: string) => void;
  openModel: (glb: string, from?: "galeria" | "pizarra") => void;
  openImage: (from: "galeria" | "pizarra" | undefined, name: string) => void;
  renderChild: (id: string) => ReactNode;
}

function AutoText({ value, onChange, onDone, placeholder, className }: {
  value: string;
  onChange: (v: string) => void;
  onDone: () => void;
  placeholder?: string;
  className?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useEffect(() => {
    const el = ref.current!;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      className={"pz-edit " + (className ?? "")}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onDone}
      onKeyDown={(e) => {
        if (e.key === "Escape") onDone();
        e.stopPropagation();
      }}
      onMouseDown={(e) => e.stopPropagation()}
    />
  );
}

function Nota(p: CardProps) {
  return (
    <>
      <NotaText {...p} />
      {p.it.generating && (
        <div className="pz-generating">
          <span className="pz-spin" /> {tr("Generando")} {p.it.genKind === "3d" ? tr("modelo 3D (1-2 min)") : tr("imagen (~20 s)")}…
          <button className="mini ghost" title={tr("Dejar de esperarla")} onMouseDown={(e) => e.stopPropagation()} onClick={() => p.update({ generating: undefined })}>
            ×
          </button>
        </div>
      )}
    </>
  );
}

function NotaText({ it, editing, setEditing, update }: CardProps) {
  if (editing)
    return (
      <AutoText
        value={it.text ?? ""}
        onChange={(text) => update({ text })}
        onDone={() => setEditing(false)}
        placeholder={tr("Escribe… (# título, - lista, **negrita**, *cursiva*)")}
      />
    );
  return it.text ? (
    <div
      className="pz-text"
      dangerouslySetInnerHTML={{ __html: renderText(it.text) }}
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest("a");
        if (a) {
          e.preventDefault();
          openUrl(a.getAttribute("href")!);
        }
      }}
    />
  ) : (
    <div className="pz-placeholder">{tr("Doble clic para escribir")}</div>
  );
}

function Titulo({ it, editing, setEditing, update }: CardProps) {
  if (editing)
    return <AutoText className="pz-title-edit" value={it.text ?? ""} onChange={(text) => update({ text })} onDone={() => setEditing(false)} placeholder={tr("Título")} />;
  return <div className="pz-title">{it.text || <span className="pz-placeholder">{tr("Título")}</span>}</div>;
}

function Tareas({ it, editing, setEditing, update }: CardProps) {
  const todos = it.todos ?? [];
  const set = (id: string, patch: Partial<{ text: string; done: boolean }>) =>
    update({ todos: todos.map((t) => (t.id === id ? { ...t, ...patch } : t)) });
  const done = todos.filter((t) => t.done && t.text).length;
  const total = todos.filter((t) => t.text).length;
  return (
    <div className="pz-todos">
      <div className="pz-todos-head">
        {editing ? (
          <input
            className="pz-inline"
            placeholder={tr("Lista de tareas")}
            value={it.title ?? ""}
            onChange={(e) => update({ title: e.target.value })}
            onMouseDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          />
        ) : (
          <b>{it.title || tr("Tareas")}</b>
        )}
        {total > 0 && (
          <span className="muted small">
            {done}/{total}
          </span>
        )}
      </div>
      {total > 0 && (
        <div className="pz-progress">
          <span style={{ width: `${(100 * done) / total}%` }} />
        </div>
      )}
      {todos.map((t, i) => (
        <div className={"pz-todo" + (t.done ? " done" : "")} key={t.id}>
          <input
            type="checkbox"
            checked={t.done}
            onChange={(e) => set(t.id, { done: e.target.checked })}
            onMouseDown={(e) => e.stopPropagation()}
          />
          {editing ? (
            <input
              className="pz-inline"
              value={t.text}
              placeholder={tr("Tarea")}
              autoFocus={!t.text && i === todos.findIndex((x) => !x.text)}
              onChange={(e) => set(t.id, { text: e.target.value })}
              onMouseDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                  const next = [...todos];
                  next.splice(i + 1, 0, { id: uid(), text: "", done: false });
                  update({ todos: next });
                } else if (e.key === "Backspace" && !t.text && todos.length > 1) {
                  e.preventDefault();
                  update({ todos: todos.filter((x) => x.id !== t.id) });
                } else if (e.key === "Escape") setEditing(false);
              }}
            />
          ) : (
            <span>{t.text || <span className="pz-placeholder">{tr("Doble clic para escribir")}</span>}</span>
          )}
        </div>
      ))}
      {editing && (
        <button
          className="mini ghost"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => update({ todos: [...todos, { id: uid(), text: "", done: false }] })}
        >
          {tr("+ Añadir tarea")}
        </button>
      )}
    </div>
  );
}

function Enlace({ it, editing, setEditing, update }: CardProps) {
  if (editing || !it.url)
    return (
      <div className="pz-link-edit" onMouseDown={(e) => e.stopPropagation()}>
        <input
          className="pz-inline"
          autoFocus
          placeholder="https://…"
          value={it.url ?? ""}
          onChange={(e) => update({ url: e.target.value.trim() })}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" || e.key === "Escape") setEditing(false);
          }}
        />
        <input
          className="pz-inline"
          placeholder={tr("Título (opcional)")}
          value={it.title ?? ""}
          onChange={(e) => update({ title: e.target.value })}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" || e.key === "Escape") setEditing(false);
          }}
        />
      </div>
    );
  return (
    <div className="pz-link">
      <span className="pz-link-icon">↗</span>
      <div>
        <a
          href={it.url}
          onClick={(e) => {
            e.preventDefault();
            openUrl(it.url!);
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {it.title || domain(it.url)}
        </a>
        <div className="muted small">{domain(it.url)}</div>
      </div>
    </div>
  );
}

function Imagen({ it, openImage }: CardProps) {
  const url = useFile(it.from, it.file);
  return (
    <div className="pz-image" onDoubleClick={(e) => (e.stopPropagation(), it.file && openImage(it.from, it.file))}>
      {url ? <img src={url} draggable={false} /> : <span className="muted small">…</span>}
      {it.title && <div className="pz-caption">{it.title}</div>}
    </div>
  );
}

function Modelo({ it, openModel, openImage }: CardProps) {
  const url = useFile(it.from ?? "galeria", it.file);
  return (
    <div className="pz-image pz-model" onDoubleClick={(e) => (e.stopPropagation(), it.file && openImage(it.from ?? "galeria", it.file))}>
      {url ? <img src={url} draggable={false} /> : <span className="muted small">{tr("sin vista previa")}</span>}
      <div className="pz-caption">
        <span>{it.title}</span>
        {it.glb && (
          <button className="mini" onMouseDown={(e) => e.stopPropagation()} onClick={() => openModel(it.glb!, it.glbFrom)}>
            {tr("Girar 3D")}
          </button>
        )}
      </div>
    </div>
  );
}

function Columna({ it, editing, setEditing, update, renderChild }: CardProps) {
  return (
    <div className="pz-column">
      <div className="pz-column-head">
        {editing ? (
          <input
            className="pz-inline"
            autoFocus
            placeholder={tr("Columna")}
            value={it.title ?? ""}
            onChange={(e) => update({ title: e.target.value })}
            onBlur={() => setEditing(false)}
            onMouseDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter" || e.key === "Escape") setEditing(false);
            }}
          />
        ) : (
          <b>{it.title || tr("Columna")}</b>
        )}
        <span className="muted small">{it.children?.length ?? 0}</span>
      </div>
      <div className="pz-column-body" data-column={it.id}>
        {(it.children ?? []).map((id) => renderChild(id))}
        {(it.children ?? []).length === 0 && <div className="pz-placeholder">{tr("Arrastra tarjetas aquí")}</div>}
      </div>
    </div>
  );
}

function Tablero({ it, boards, openBoard, editing, setEditing, update }: CardProps) {
  const b = it.board ? boards[it.board] : undefined;
  const count = b?.items.length ?? 0;
  return (
    <div className="pz-board" onDoubleClick={(e) => (e.stopPropagation(), !editing && it.board && openBoard(it.board))}>
      <div className="pz-board-icon">▦</div>
      {editing ? (
        <input
          className="pz-inline"
          autoFocus
          value={b?.name ?? ""}
          placeholder={tr("Nombre del tablero")}
          onFocus={(e) => e.target.select()}
          onChange={(e) => update({ title: e.target.value })}
          onBlur={() => setEditing(false)}
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" || e.key === "Escape") setEditing(false);
          }}
        />
      ) : (
        <b>{b?.name || tr("Tablero")}</b>
      )}
      <span className="muted small">{count === 1 ? tr("1 tarjeta") : tr("{0} tarjetas", count)} {tr("· doble clic para abrir")}</span>
    </div>
  );
}

function Color({ it, editing, setEditing, update }: CardProps) {
  const c = it.text || "#888888";
  return (
    <div className="pz-swatch">
      <label className="pz-swatch-color" style={{ background: c }} onMouseDown={(e) => e.stopPropagation()}>
        <input type="color" value={/^#[0-9a-f]{6}$/i.test(c) ? c : "#888888"} onChange={(e) => update({ text: e.target.value })} />
      </label>
      {editing ? (
        <input
          className="pz-inline"
          autoFocus
          placeholder={tr("Nombre")}
          value={it.title ?? ""}
          onChange={(e) => update({ title: e.target.value })}
          onBlur={() => setEditing(false)}
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" || e.key === "Escape") setEditing(false);
          }}
        />
      ) : (
        <div>
          {it.title && <b>{it.title} </b>}
          <code>{c}</code>
        </div>
      )}
    </div>
  );
}

const INKS = ["currentColor", "#e05050", "#3a8ee6", "#40b060", "#e0a020"];

function Boceto({ it, editing, update }: CardProps) {
  const [ink, setInk] = useState(INKS[0]);
  const svg = useRef<SVGSVGElement>(null);
  const drawing = useRef<number[] | null>(null);
  const strokes = it.strokes ?? [];
  const point = (e: React.PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    const k = it.w / r.width;
    return [Math.round((e.clientX - r.left) * k), Math.round((e.clientY - r.top) * k)];
  };
  const path = (p: number[]) => "M" + p.reduce<string[]>((a, v, i) => (i % 2 ? (a.push(`${p[i - 1]} ${v}`), a) : a), []).join(" L");
  return (
    <div className={"pz-sketch" + (editing ? " editing" : "")}>
      <svg
        ref={svg}
        viewBox={`0 0 ${it.w} ${it.h ?? 260}`}
        onPointerDown={(e) => {
          if (!editing) return;
          e.stopPropagation();
          (e.target as Element).setPointerCapture(e.pointerId);
          drawing.current = point(e);
          update({ strokes: [...strokes, { c: ink, p: drawing.current }] });
        }}
        onPointerMove={(e) => {
          if (!drawing.current) return;
          drawing.current = [...drawing.current, ...point(e)];
          update({ strokes: [...strokes.slice(0, -1), { c: ink, p: drawing.current }] });
        }}
        onPointerUp={() => (drawing.current = null)}
        onMouseDown={(e) => editing && e.stopPropagation()}
      >
        {strokes.map((s, i) => (
          <path key={i} d={path(s.p)} stroke={s.c} />
        ))}
      </svg>
      {editing && (
        <div className="pz-sketch-tools" onMouseDown={(e) => e.stopPropagation()}>
          {INKS.map((c) => (
            <button key={c} className={"pz-ink" + (c === ink ? " on" : "")} style={{ color: c }} onClick={() => setInk(c)}>
              ●
            </button>
          ))}
          <button className="mini ghost" onClick={() => update({ strokes: strokes.slice(0, -1) })}>
            {tr("Deshacer trazo")}
          </button>
          <button className="mini ghost" onClick={() => update({ strokes: [] })}>
            {tr("Borrar")}
          </button>
        </div>
      )}
      {!editing && strokes.length === 0 && <div className="pz-placeholder pz-sketch-hint">{tr("Doble clic para dibujar")}</div>}
    </div>
  );
}

export function CardBody(p: CardProps) {
  switch (p.it.kind) {
    case "nota":
      return <Nota {...p} />;
    case "titulo":
      return <Titulo {...p} />;
    case "tareas":
      return <Tareas {...p} />;
    case "enlace":
      return <Enlace {...p} />;
    case "imagen":
    case "captura":
      return <Imagen {...p} />;
    case "modelo":
      return <Modelo {...p} />;
    case "columna":
      return <Columna {...p} />;
    case "tablero":
      return <Tablero {...p} />;
    case "color":
      return <Color {...p} />;
    case "boceto":
      return <Boceto {...p} />;
  }
}
