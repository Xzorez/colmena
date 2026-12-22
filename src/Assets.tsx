import { tr, locale } from "./idioma";
import { lazy, Suspense, useEffect, useState } from "react";
import { api, Asset, AssetJob, Snapshot } from "./api";
import { JobsList } from "./Generaciones";

const Visor3D = lazy(() => import("./Visor3D"));

const cache = new Map<string, Promise<string>>();
function useData(name?: string) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!name) return;
    if (!cache.has(name)) cache.set(name, api.assetData(name));
    cache.get(name)!.then(setUrl).catch(() => setUrl(null));
  }, [name]);
  return url;
}

function Thumb({ a, onOpen, onModel }: { a: Asset; onOpen: (name: string) => void; onModel: (a: Asset) => void }) {
  const name = a.tipo === "3d" ? a.vista ?? a.concepto : a.archivo;
  const url = useData(name);
  const open = () => (a.tipo === "3d" ? onModel(a) : name && onOpen(name));
  return (
    <div
      className={"asset-thumb" + (a.tipo === "3d" ? " wide model" : "")}
      onClick={open}
      title={a.tipo === "3d" ? tr("Abrir el visor 3D") : undefined}
    >
      {url ? <img src={url} alt={a.ruta} /> : <span className="muted small">{name ? "…" : tr("sin vista")}</span>}
    </div>
  );
}

function Big({ name, onClose }: { name: string; onClose: () => void }) {
  const url = useData(name);
  return (
    <div
      className="asset-big"
      onClick={(e) => {
        // The viewer sits inside the gallery's backdrop: without this the click
        // would bubble up and close the gallery too.
        e.stopPropagation();
        onClose();
      }}
    >
      {url && <img src={url} />}
    </div>
  );
}

/** The 3D viewer for a gallery model: turn it, preset views, wireframe. Esc or a click outside closes only the viewer. */
function ModelBig({ a, onClose }: { a: Asset; onClose: () => void }) {
  const url = useData(a.archivo);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [onClose]);
  return (
    <div
      className="model-big"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div className="panel island" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <code title={a.prompt}>{a.ruta}</code>
          <span className="muted small">{tr("Arrastra para girar · rueda para acercar · clic derecho para mover")}</span>
          <div className="spacer" />
          <button className="mini" onClick={onClose}>
            {tr("Cerrar")}
          </button>
        </div>
        <Suspense fallback={<p className="muted">{tr("Cargando visor…")}</p>}>
          {url ? <Visor3D url={url} menu /> : <p className="muted">{tr("Cargando modelo…")}</p>}
        </Suspense>
      </div>
    </div>
  );
}

function Shot({ name, onOpen }: { name: string; onOpen: (name: string) => void }) {
  const url = useData(name);
  return (
    <div className="shot" onClick={() => onOpen(name)}>
      {url ? <img src={url} /> : <span className="muted small">…</span>}
    </div>
  );
}

function Compare({ before, after, onOpen }: { before: Asset; after: Asset; onOpen: (name: string) => void }) {
  const last = (a: Asset) => (a.capturas ?? [a.archivo]).slice(-1)[0];
  const [split, setSplit] = useState(50);
  const a = useData(last(before));
  const b = useData(last(after));
  const when = (x: Asset) => new Date(x.fecha * 1000).toLocaleString(locale(), { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  return (
    <div className="compare">
      <div className="compare-view" onMouseMove={(e) => {
        if (e.buttons !== 1) return;
        const r = e.currentTarget.getBoundingClientRect();
        setSplit(Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100)));
      }}>
        {b && <img src={b} onDoubleClick={() => onOpen(last(after))} />}
        {a && <img className="before" src={a} style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />}
        <div className="compare-bar" style={{ left: `${split}%` }} />
        <span className="compare-tag left">{tr("Antes ·")} {when(before)}</span>
        <span className="compare-tag right">{tr("Después ·")} {when(after)}</span>
      </div>
      <input type="range" min={0} max={100} value={split} onChange={(e) => setSplit(+e.target.value)} />
      <small className="muted">{tr("Antes:")} {before.prompt}{tr(". Arrastra sobre la imagen o usa la barra.")}</small>
    </div>
  );
}

function Captures({ list, run, onOpen }: { list: Asset[]; run: (p: Promise<unknown>) => void; onOpen: (name: string) => void }) {
  const [comparing, setComparing] = useState<string | null>(null);
  return (
    <div className="captures">
      <div className="row">
        <p className="muted small">
          {tr("Colmena ejecuta el juego sin ventana y guarda unas capturas: después de cada integración, cuando las pides y cuando Claude revisa el resultado. Tu partida guardada no se toca.")}
        </p>
        <div className="spacer" />
        <button className="primary" onClick={() => run(api.capture(tr("Capturas a mano")))}>
          {tr("Sacar capturas ahora")}
        </button>
      </div>
      {list.length === 0 && <p className="muted small">{tr("Todavía no hay capturas.")}</p>}
      {list.map((a, n) => (
        <div className="capture" key={a.id}>
          <div className="capture-head">
            <b>{a.prompt}</b>
            <span className="muted small">
              {new Date(a.fecha * 1000).toLocaleString(locale(), { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
              {a.commit && ` · ${a.commit}`}
              {a.tarea && tr(" · tarea {0}", a.tarea)}
            </span>
            {(a.errores?.length ?? 0) > 0 && <span className="difficulty d-hard">{a.errores!.length} {tr("errores")}</span>}
            <div className="spacer" />
            {list[n + 1] && (
              <button className="mini" onClick={() => setComparing(comparing === a.id ? null : a.id)}>
                {comparing === a.id ? tr("Ver capturas") : tr("Comparar con la anterior")}
              </button>
            )}
          </div>
          {comparing === a.id && list[n + 1] ? (
            <Compare before={list[n + 1]} after={a} onOpen={onOpen} />
          ) : (
          <div className="shots">
            {(a.capturas ?? [a.archivo]).map((n) => (
              <Shot key={n} name={n} onOpen={onOpen} />
            ))}
          </div>
          )}
          {(a.errores?.length ?? 0) > 0 && (
            <details className="small">
              <summary>{tr("Errores del juego")}</summary>
              <pre className="mono">{a.errores!.join("\n")}</pre>
            </details>
          )}
        </div>
      ))}
    </div>
  );
}

/** Lines of a batch: "path: description", or just a description (then saved in `folder`, named after it). */
export function batchJobs(text: string, folder: string, ext: string): { prompt: string; path: string }[] {
  const dir = folder.trim().replace(/\/+$/, "");
  const used = new Set<string>();
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const m = new RegExp(`^([^:\\s]+\\.${ext}):\\s*(.+)$`, "i").exec(line);
      if (m) return { path: m[1], prompt: m[2] };
      let name =
        line
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .replace(/\b(icon|of|an?|the|game|ui|low-poly|stylized)\b/g, " ")
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "")
          .slice(0, 32) || "asset";
      for (let n = 2; used.has(name); n++) name = `${name.replace(/_\d+$/, "")}_${n}`;
      used.add(name);
      return { prompt: line, path: dir ? `${dir}/${name}.${ext}` : "" };
    });
}

export function AssetsModal({
  snap,
  jobs: generating,
  run,
  onClose,
}: {
  snap: Snapshot;
  jobs: AssetJob[];
  run: (p: Promise<unknown>) => void;
  onClose: () => void;
}) {
  const [list, setList] = useState<Asset[]>([]);
  const [kind, setKind] = useState<"imagen" | "3d">("imagen");
  const [prompt, setPrompt] = useState("");
  const [path, setPath] = useState("");
  const [size, setSize] = useState("512x512");
  const [transparent, setTransparent] = useState(true);
  const [quality, setQuality] = useState(true);
  const [faces, setFaces] = useState(10000);
  const [tiles, setTiles] = useState(1);
  const [ref, setRef] = useState("");
  const [big, setBig] = useState<string | null>(null);
  const [model, setModel] = useState<Asset | null>(null);
  const [tab, setTabState] = useState<"imagen" | "3d" | "capturas">("imagen");
  // The generator form follows the tab: on «Modelos 3D» it makes models.
  const setTab = (t: "imagen" | "3d" | "capturas") => {
    setTabState(t);
    if (t !== "capturas") setKind(t);
  };
  const count = (tipo: Asset["tipo"]) => list.filter((a) => a.tipo === tipo).length;
  const [batch, setBatch] = useState(false);
  const [style, setStyle] = useState<string | null>(null);
  const [savedStyle, setSavedStyle] = useState("");
  useEffect(() => {
    api.assetStyle().then((s) => (setStyle(s), setSavedStyle(s))).catch(() => setStyle(""));
  }, []);

  useEffect(() => {
    api.assetsList().then(setList).catch(() => {});
  }, [snap.assets_running, snap.log.length]);

  const submit = () => {
    const opts =
      kind === "imagen"
        ? ["--tam", size, ...(transparent ? ["--transparente"] : []), ...(quality ? [] : ["--rapida"]), ...(ref.trim() ? ["--ref", ref.trim()] : [])]
        : ["--caras", String(faces), "--huella", String(tiles), ...(quality ? [] : ["--rapida"])];
    if (batch) {
      const jobs = batchJobs(prompt, path, kind === "3d" ? "glb" : "png");
      run(api.assetBatch(kind, jobs, opts).then(() => setPrompt("")));
    } else run(api.assetGenerate({ kind, prompt, path, opts }).then(() => setPrompt("")));
  };
  const jobs = batch ? batchJobs(prompt, path, kind === "3d" ? "glb" : "png") : [];

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal wide assets island" onClick={(e) => e.stopPropagation()}>
        <h2>
          {tr("Galería")} {snap.assets_running > 0 && <span className="badge">{tr("trabajando")} {snap.assets_running}</span>}
        </h2>
        <div className="row">
          <div className="seg">
            <button className={tab === "imagen" ? "on" : ""} onClick={() => setTab("imagen")}>
              {tr("Imágenes")} <span className="count">{count("imagen")}</span>
            </button>
            <button className={tab === "3d" ? "on" : ""} onClick={() => setTab("3d")}>
              {tr("Modelos 3D")} <span className="count">{count("3d")}</span>
            </button>
            <button className={tab === "capturas" ? "on" : ""} onClick={() => setTab("capturas")}>
              {tr("Capturas del juego")} <span className="count">{count("captura")}</span>
            </button>
          </div>
        </div>
        <JobsList jobs={generating} />
        {tab === "capturas" ? (
          <Captures list={list.filter((a) => a.tipo === "captura")} run={run} onOpen={setBig} />
        ) : (
          <>
        <p className="muted small">
          {tr("Imágenes con NoctQ y modelos 3D con Pixal3D, en tu ComfyUI. El orquestador y los agentes usan lo mismo con")}{" "}
          <code>colmena-asset</code>{tr("; todo lo generado aparece aquí. Lo que generes desde aquí va a la rama principal con su commit.")}
        </p>
        <div className="asset-form">
          <div className="row">
            <input
              className="grow"
              placeholder={tr("Estilo del proyecto, en inglés: stylized low-poly, warm hand-painted colors, soft lighting…")}
              value={style ?? ""}
              onChange={(e) => setStyle(e.target.value)}
              title={tr("Se añade a todo lo que se genera (también lo de los agentes) para que los assets casen entre sí")}
            />
            <button
              className="mini"
              disabled={style === null || style === savedStyle}
              onClick={() => run(api.setAssetStyle(style ?? "").then(() => setSavedStyle(style ?? "")))}
            >
              {tr("Guardar estilo")}
            </button>
          </div>
          <div className="seg">
            <button className={kind === "imagen" ? "on" : ""} onClick={() => setTab("imagen")}>
              {tr("Imagen")}
            </button>
            <button className={kind === "3d" ? "on" : ""} onClick={() => setTab("3d")}>
              {tr("Modelo 3D")}
            </button>
            <div className="spacer" />
            <label className="check" title={tr("Una línea por asset; se generan uno detrás de otro con el mismo estilo")}>
              <input type="checkbox" checked={batch} onChange={(e) => setBatch(e.target.checked)} />
              {tr("Varios a la vez")}
            </label>
          </div>
          <textarea
            rows={batch ? 7 : 3}
            placeholder={
              batch
                ? kind === "imagen"
                  ? tr("Uno por línea, con la misma configuración y el estilo del proyecto:\nwooden logs icon\nstone blocks icon\nassets/iconos/hierro.png: iron ore chunk icon   ← con ruta propia")
                  : tr("Uno por línea:\nsmall wooden house\nassets/modelos/granja.glb: farm with a red barn")
                : kind === "imagen"
                ? tr("Qué dibujar y con qué estilo (mejor en inglés): game UI icon of an iron ingot, stylized low-poly…")
                : tr("Qué modelar (mejor en inglés): a low-poly stone quarry building with a wooden crane, city builder asset…")
            }
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <div className="row">
            <input
              className="grow"
              placeholder={
                batch ? tr("Carpeta para los que no llevan ruta: assets/iconos/") : kind === "imagen" ? "assets/iconos/lingote.png" : "assets/modelos/cantera.glb"
              }
              value={path}
              onChange={(e) => setPath(e.target.value)}
            />
            {kind === "imagen" ? (
              <>
                <input className="narrow" value={size} onChange={(e) => setSize(e.target.value)} title={tr("Tamaño final, ANCHOxALTO")} />
                <label className="check">
                  <input type="checkbox" checked={transparent} onChange={(e) => setTransparent(e.target.checked)} />
                  {tr("Transparente")}
                </label>
              </>
            ) : (
              <>
              <label className="inline">
                {tr("Caras")}
                <input className="narrow" type="number" min={500} step={500} value={faces} onChange={(e) => setFaces(+e.target.value || 10000)} />
              </label>
              <label className="inline" title={tr("Lado mayor en planta, en unidades del juego (casillas). Queda apoyado en el suelo y centrado. 0: tal cual sale")}>
                {tr("Casillas")}
                <input className="narrow" type="number" min={0} step={0.5} value={tiles} onChange={(e) => setTiles(Math.max(0, +e.target.value))} />
              </label>
              </>
            )}
            <label className="check" title={tr("25 pasos en vez de 8: más lento, pero con más detalle (desmárcalo solo para pruebas rápidas)")}>
              <input type="checkbox" checked={quality} onChange={(e) => setQuality(e.target.checked)} />
              {tr("Calidad")}
            </label>
          </div>
          {kind === "imagen" && !batch && (
            <input
              placeholder={tr("Variante de (opcional): ruta de un asset ya hecho para sacar otra versión del mismo objeto (nivel 2, otro color…)")}
              value={ref}
              onChange={(e) => setRef(e.target.value)}
            />
          )}
          <div className="row">
            <small className="muted">
              {batch
                ? jobs.length
                  ? `${jobs.length} assets: ${jobs.map((j) => j.path.split("/").pop()).join(", ")}`
                  : tr("Escribe una descripción por línea.")
                : kind === "imagen"
                  ? quality ? tr("Unos 40 s (20 s sin calidad, con menos detalle).") : tr("Unos 20 s: modo rápido, con menos detalle.")
                  : tr("Unos 2-3 min: primero dibuja el concepto y luego lo pasa a 3D.")}
            </small>
            <div className="spacer" />
            <button
              className="primary"
              onClick={submit}
              disabled={batch ? !jobs.length || jobs.some((j) => !j.path) : !prompt.trim() || !path.trim()}
              title={batch && jobs.some((j) => !j.path) ? tr("Pon una carpeta o una ruta en cada línea") : undefined}
            >
              {batch ? tr("Generar {0}", jobs.length || "") : tr("Generar")}
            </button>
          </div>
        </div>
        <div className={"asset-grid" + (tab === "3d" ? " models" : "")}>
          {list.filter((a) => a.tipo === tab).length === 0 && (
            <p className="muted small">{tab === "3d" ? tr("Todavía no hay modelos 3D en este proyecto.") : tr("Todavía no hay imágenes en este proyecto.")}</p>
          )}
          {list.filter((a) => a.tipo === tab).map((a) => (
            <div className="asset-card" key={a.id}>
              <Thumb a={a} onOpen={setBig} onModel={setModel} />
              <div className="asset-meta">
                <span className={"difficulty " + (a.tipo === "3d" ? "d-hard" : "d-easy")}>{a.tipo === "3d" ? "3D" : tr("Imagen")}</span>
                <code title={a.ruta}>{a.ruta}</code>
              </div>
              <div className="card-prompt" title={a.prompt}>
                {a.prompt}
              </div>
              <div className="muted small">
                {new Date(a.fecha * 1000).toLocaleString(locale(), { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                {a.tarea && tr(" · tarea {0}", a.tarea)}
                {a.caras ? tr(" · {0} caras", a.caras) : a.tam ? ` · ${a.tam}` : ""}
              </div>
            </div>
          ))}
        </div>
          </>
        )}
        <div className="row">
          <div className="spacer" />
          <button className="ghost" onClick={onClose}>
            {tr("Cerrar")}
          </button>
        </div>
      </div>
      {big && <Big name={big} onClose={() => setBig(null)} />}
      {model && <ModelBig a={model} onClose={() => setModel(null)} />}
    </div>
  );
}
