import { useEffect, useState } from "react";
import { api, Asset, Snapshot } from "./api";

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

function Thumb({ a, onOpen }: { a: Asset; onOpen: (name: string) => void }) {
  const name = a.tipo === "3d" ? a.vista ?? a.concepto : a.archivo;
  const url = useData(name);
  return (
    <div className={"asset-thumb" + (a.tipo === "3d" ? " wide" : "")} onClick={() => name && onOpen(name)}>
      {url ? <img src={url} alt={a.ruta} /> : <span className="muted small">{name ? "…" : "sin vista"}</span>}
    </div>
  );
}

function Big({ name, onClose }: { name: string; onClose: () => void }) {
  const url = useData(name);
  return (
    <div className="asset-big" onClick={onClose}>
      {url && <img src={url} />}
    </div>
  );
}

export function AssetsModal({ snap, run, onClose }: { snap: Snapshot; run: (p: Promise<unknown>) => void; onClose: () => void }) {
  const [list, setList] = useState<Asset[]>([]);
  const [kind, setKind] = useState<"imagen" | "3d">("imagen");
  const [prompt, setPrompt] = useState("");
  const [path, setPath] = useState("");
  const [size, setSize] = useState("512x512");
  const [transparent, setTransparent] = useState(true);
  const [quality, setQuality] = useState(false);
  const [faces, setFaces] = useState(6000);
  const [ref, setRef] = useState("");
  const [big, setBig] = useState<string | null>(null);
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
        ? ["--tam", size, ...(transparent ? ["--transparente"] : []), ...(quality ? ["--calidad"] : []), ...(ref.trim() ? ["--ref", ref.trim()] : [])]
        : ["--caras", String(faces), ...(quality ? ["--calidad"] : [])];
    run(api.assetGenerate({ kind, prompt, path, opts }).then(() => setPrompt("")));
  };

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal wide assets island" onClick={(e) => e.stopPropagation()}>
        <h2>
          Assets {snap.assets_running > 0 && <span className="badge">generando {snap.assets_running}</span>}
        </h2>
        <p className="muted small">
          Imágenes con NoctQ y modelos 3D con Pixal3D, en tu ComfyUI. El orquestador y los agentes usan lo mismo con{" "}
          <code>colmena-asset</code>; todo lo generado aparece aquí. Lo que generes desde aquí va a la rama principal con su commit.
        </p>
        <div className="asset-form">
          <div className="row">
            <input
              className="grow"
              placeholder="Estilo del proyecto, en inglés: stylized low-poly, warm hand-painted colors, soft lighting…"
              value={style ?? ""}
              onChange={(e) => setStyle(e.target.value)}
              title="Se añade a todo lo que se genera (también lo de los agentes) para que los assets casen entre sí"
            />
            <button
              className="mini"
              disabled={style === null || style === savedStyle}
              onClick={() => run(api.setAssetStyle(style ?? "").then(() => setSavedStyle(style ?? "")))}
            >
              Guardar estilo
            </button>
          </div>
          <div className="seg">
            <button className={kind === "imagen" ? "on" : ""} onClick={() => setKind("imagen")}>
              Imagen
            </button>
            <button className={kind === "3d" ? "on" : ""} onClick={() => setKind("3d")}>
              Modelo 3D
            </button>
          </div>
          <textarea
            rows={3}
            placeholder={
              kind === "imagen"
                ? "Qué dibujar y con qué estilo (mejor en inglés): game UI icon of an iron ingot, stylized low-poly…"
                : "Qué modelar (mejor en inglés): a low-poly stone quarry building with a wooden crane, city builder asset…"
            }
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <div className="row">
            <input
              className="grow"
              placeholder={kind === "imagen" ? "assets/iconos/lingote.png" : "assets/modelos/cantera.glb"}
              value={path}
              onChange={(e) => setPath(e.target.value)}
            />
            {kind === "imagen" ? (
              <>
                <input className="narrow" value={size} onChange={(e) => setSize(e.target.value)} title="Tamaño final, ANCHOxALTO" />
                <label className="check">
                  <input type="checkbox" checked={transparent} onChange={(e) => setTransparent(e.target.checked)} />
                  Transparente
                </label>
              </>
            ) : (
              <label className="inline">
                Caras
                <input className="narrow" type="number" min={500} step={500} value={faces} onChange={(e) => setFaces(+e.target.value || 6000)} />
              </label>
            )}
            <label className="check" title="25 pasos en vez de 8: más lento, sigue mejor el estilo">
              <input type="checkbox" checked={quality} onChange={(e) => setQuality(e.target.checked)} />
              Calidad
            </label>
          </div>
          {kind === "imagen" && (
            <input
              placeholder="Variante de (opcional): ruta de un asset ya hecho para sacar otra versión del mismo objeto (nivel 2, otro color…)"
              value={ref}
              onChange={(e) => setRef(e.target.value)}
            />
          )}
          <div className="row">
            <small className="muted">
              {kind === "imagen" ? "Unos 20 s (40 s con calidad)." : "Unos 1-2 min: primero dibuja el concepto y luego lo pasa a 3D."}
            </small>
            <div className="spacer" />
            <button className="primary" onClick={submit} disabled={!prompt.trim() || !path.trim()}>
              Generar
            </button>
          </div>
        </div>
        <div className="asset-grid">
          {list.length === 0 && <p className="muted small">Todavía no hay nada generado en este proyecto.</p>}
          {list.map((a) => (
            <div className="asset-card" key={a.id}>
              <Thumb a={a} onOpen={setBig} />
              <div className="asset-meta">
                <span className={"difficulty " + (a.tipo === "3d" ? "d-hard" : "d-easy")}>{a.tipo === "3d" ? "3D" : "Imagen"}</span>
                <code title={a.ruta}>{a.ruta}</code>
              </div>
              <div className="card-prompt" title={a.prompt}>
                {a.prompt}
              </div>
              <div className="muted small">
                {new Date(a.fecha * 1000).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                {a.tarea && ` · tarea ${a.tarea}`}
                {a.caras ? ` · ${a.caras} caras` : a.tam ? ` · ${a.tam}` : ""}
              </div>
            </div>
          ))}
        </div>
        <div className="row">
          <div className="spacer" />
          <button className="ghost" onClick={onClose}>
            Cerrar
          </button>
        </div>
      </div>
      {big && <Big name={big} onClose={() => setBig(null)} />}
    </div>
  );
}
