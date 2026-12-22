import { tr, locale, cambiarIdioma, idiomaActual, type Idioma } from "./idioma";
import { useEffect, useMemo, useState } from "react";
import { lazy, Suspense } from "react";
import { open, ask } from "@tauri-apps/plugin-dialog";
import { api, onSnapshot, AGENTS, CHAT, STATUS_LABEL, DIFFICULTY_LABEL, useAgentOptions, Snapshot, Task, Settings, AssetJob, Status, tokens, money, duration, totalTokens } from "./api";
import { StatsModal, NightModal, ReportModal, ReviewModal } from "./Panels";
import { AssetsModal } from "./Assets";
import { useAssetJobs, JobsPill, CardJobs } from "./Generaciones";
import { Terminal } from "./Terminal";
import { Dropdown } from "./Dropdown";
import "./App.css";

const Pizarra = lazy(() => import("./Pizarra"));

const COLUMNS: { title: string; statuses: Status[] }[] = [
  { title: tr("Pendientes"), statuses: ["pending"] },
  { title: tr("En curso"), statuses: ["running", "waiting"] },
  { title: tr("Entregadas"), statuses: ["review", "delivered", "landing"] },
  { title: tr("Integradas"), statuses: ["landed"] },
  { title: tr("Fallidas"), statuses: ["failed", "cancelled"] },
];

const time = (s: number) =>
  new Date(s * 1000).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });

function Hex({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      <path d="M12 2 21 7v10l-9 5-9-5V7z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
      <path d="M12 8 15.5 10v4L12 16l-3.5-2v-4z" fill="currentColor" />
    </svg>
  );
}

export default function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const jobs = useAssetJobs(!!snap?.project);
  const [error, setError] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string[]>([]);
  const [modal, setModal] = useState<null | "settings" | "memory" | "stats" | "night" | "assets">(null);
  const [review, setReview] = useState<string | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(() => localStorage.getItem("colmena.chat") !== "0");
  const [view, setViewState] = useState<"agentes" | "pizarra">(() => (localStorage.getItem("colmena.vista") === "pizarra" ? "pizarra" : "agentes"));
  // The whiteboard stays mounted once opened, so switching back and forth keeps its place.
  const [pizarraSeen, setPizarraSeen] = useState(view === "pizarra");
  const setView = (v: "agentes" | "pizarra") => {
    setViewState(v);
    if (v === "pizarra") setPizarraSeen(true);
    localStorage.setItem("colmena.vista", v);
  };
  const toggleChat = () =>
    setChatOpen((v) => {
      localStorage.setItem("colmena.chat", v ? "0" : "1");
      return !v;
    });

  useEffect(() => {
    const un = onSnapshot(setSnap);
    api.snapshot().then(async (s) => {
      setSnap(s);
      if (!s.project) {
        const last = await api.lastProject();
        if (last) api.openProject(last).then(setSnap).catch(() => {});
      }
    });
    return () => {
      un.then((f) => f());
    };
  }, []);

  const run = (p: Promise<unknown>) => p.catch((e) => setError(String(e)));

  const chooseProject = async () => {
    const dir = await open({ directory: true, title: tr("Elige la carpeta del proyecto") });
    if (typeof dir !== "string") return;
    const state = await api.projectState(dir).catch(() => "ready" as const);
    if (state !== "ready") {
      const ok = await ask(
        state === "not_repo"
          ? tr("«{0}» todavía no es un proyecto de Colmena.\n\nColmena hará git init y un primer commit con lo que haya en la carpeta (si no hay .gitignore, creará uno que deja fuera node_modules, .venv, target, dist…).", dir)
          : tr("«{0}» es un repositorio sin ningún commit.\n\nColmena hará un primer commit con lo que haya en la carpeta.", dir),
        { title: tr("¿Preparar esta carpeta como proyecto?"), kind: "info", okLabel: tr("Preparar"), cancelLabel: tr("Cancelar") },
      );
      if (!ok) return;
      try {
        await api.prepareProject(dir);
      } catch (e) {
        setError(String(e));
        return;
      }
    }
    run(api.openProject(dir).then(setSnap));
  };

  const tasks = snap?.board.tasks ?? [];
  const tiles = useMemo(() => {
    const active = tasks.filter((t) => t.status === "running" || t.status === "waiting").map((t) => t.id);
    const ids = [...active, ...pinned.filter((id) => !active.includes(id) && tasks.some((t) => t.id === id))];
    return ids.map((id) => tasks.find((t) => t.id === id)!);
  }, [tasks, pinned]);

  const pin = (id: string) => setPinned((p) => (p.includes(id) ? p : [...p, id]));
  const unpin = (id: string) => setPinned((p) => p.filter((x) => x !== id));

  if (!snap) return null;

  if (!snap.project) {
    return (
      <div className="welcome">
        <div className="welcome-card island">
          <div className="brand big">
            <Hex size={44} /> Colmena
          </div>
          <p>
            {tr("Tu equipo de agentes de programación. Das un objetivo, el orquestador lo reparte en tareas y cada agente trabaja en su propia rama. Colmena integra el trabajo, lo comprueba y te deja el push a ti.")}
          </p>
          <button className="primary" onClick={chooseProject}>
            {tr("Abrir un proyecto")}
          </button>
          {error && <div className="error">{error}</div>}
        </div>
      </div>
    );
  }

  const counts = {
    active: tasks.filter((t) => t.status === "running" || t.status === "waiting").length,
    landed: tasks.filter((t) => t.status === "landed").length,
  };

  return (
    <div className={(chatOpen ? "app with-chat" : "app") + (view === "pizarra" ? " view-pizarra" : "")}>
      <header className="island">
        <div className="brand">
          <Hex /> Colmena
        </div>
        <button className="ghost project" onClick={chooseProject} title={tr("Cambiar de proyecto")}>
          {snap.project.split("/").pop()}
          <span className="branch">⎇ {snap.branch}</span>
        </button>
        <div className="tabs">
          <button className={view === "agentes" ? "on" : ""} onClick={() => setView("agentes")}>
            {tr("Agentes")}
          </button>
          <button className={view === "pizarra" ? "on" : ""} onClick={() => setView("pizarra")}>
            {tr("Pizarra")}
          </button>
        </div>
        <span className="sep" />
        <div className="stats">
          <span>
            <b>{counts.active}</b>/{snap.board.settings.max_agents} {tr("agentes")}
          </span>
          <span>
            <b>{counts.landed}</b> {tr("integradas")}
          </span>
        </div>
        {snap.board.night ? (
          <button className="pill night" onClick={() => setModal("night")}>
            {tr("☾ Turno de noche hasta las")} {time(snap.board.night.until)}
          </button>
        ) : (
          snap.board.paused && (
            <button className="pill" onClick={() => run(api.setPaused(false))} title={tr("No arranca ninguna tarea nueva")}>
              {tr("En pausa · Reanudar")}
            </button>
          )
        )}
        {snap.board.unread_report && (
          <button className="pill" onClick={() => setReport(snap.board.unread_report)}>
            {tr("Informe de la noche")}
          </button>
        )}
        <div className="spacer" />
        {snap.playing ? (
          <button className="pill" onClick={() => run(api.stopPlay())} title={tr("Cierra el juego abierto con «Jugar»")}>
            {tr("■ Cerrar juego")}
          </button>
        ) : (
          <button
            className="pill play"
            onClick={() => run(api.play())}
            title={snap.play_cmd ? tr("Abre lo último integrado: {0}", snap.play_cmd) : tr("Pon en Ajustes el comando para jugar")}
          >
            {tr("▶ Jugar")}
          </button>
        )}
        {snap.play_cmd && (
          <button
            className="ghost"
            onClick={() => run(api.balanceTest())}
            title={tr("Un agente juega solo con un bot, mide la economía y te deja el informe y propuestas en la pizarra (no cambia el juego)")}
          >
            {tr("Probar balance")}
          </button>
        )}
        {!snap.board.paused && !snap.board.night && (
          <button className="ghost" onClick={() => run(api.setPaused(true))} title={tr("No arrancar tareas nuevas")}>
            {tr("Pausar")}
          </button>
        )}
        <button className={chatOpen ? "ghost on" : "ghost"} onClick={toggleChat} title={tr("Mostrar u ocultar el chat con el orquestador")}>
          {tr("Orquestador")}
        </button>
        <button className="ghost" onClick={() => setModal("assets")}>
          {tr("Galería")}{snap.assets_running > 0 && !jobs.length && " …"}
        </button>
        <JobsPill jobs={jobs} onOpen={() => setModal("assets")} />
        <button className="ghost" onClick={() => setModal("night")}>
          {tr("Noche")}
        </button>
        <button className="ghost" onClick={() => setModal("stats")}>
          {tr("Estadísticas")}
        </button>
        <button className="ghost" onClick={() => setModal("memory")}>
          {tr("Memoria")}
        </button>
        <button className="ghost" onClick={() => setModal("settings")}>
          {tr("Ajustes")}
        </button>
      </header>

      {error && (
        <div className="toast" onClick={() => setError(null)}>
          {error} <span>×</span>
        </div>
      )}

      <aside>
        <Composer snap={snap} run={run} />
        <Needs snap={snap} run={run} onOpen={pin} onReview={setReview} onReport={setReport} />
        <section className="log island">
          <h3 className="label">{tr("Actividad")}</h3>
          <ul>
            {[...snap.log].reverse().map((l, i) => (
              <li key={i}>
                <time>{time(l.at)}</time> {l.text}
              </li>
            ))}
          </ul>
        </section>
      </aside>

      <main>
        <div className="board">
          {COLUMNS.map((col) => {
            const list = tasks.filter((t) => col.statuses.includes(t.status));
            return (
              <div className={"column island" + (col.statuses.includes("waiting") && list.some((t) => t.status === "waiting") ? " hot" : "")} key={col.title}>
                <h3 className="label">
                  {col.title} <span className="count">{list.length}</span>
                </h3>
                <div className="cards">
                  {list.map((t) => (
                    <Card key={t.id} task={t} snap={snap} jobs={jobs.filter((j) => j.tarea === t.id)} run={run} onOpen={() => pin(t.id)} onReview={() => setReview(t.id)} />
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        <div className={`tiles n${Math.min(tiles.length, 6)}`}>
          {tiles.length === 0 && (
            <div className="tiles-empty island">
              {tr("Aquí aparecerán las terminales de los agentes mientras trabajan. Puedes escribirles directamente.")}
            </div>
          )}
          {tiles.map((t) => (
            <div className={`tile island s-${t.status}`} key={t.id}>
              <div className="tile-head">
                <span className={`dot s-${t.status}`} />
                <b>{t.title}</b>
                <span className="muted">
                  {AGENTS[t.agent] ?? t.agent} · {STATUS_LABEL[t.status]}
                </span>
                <div className="spacer" />
                {(t.status === "running" || t.status === "waiting") && (
                  <button className="mini" onClick={() => run(api.deliver(t.id))}>
                    {tr("Entregar")}
                  </button>
                )}
                {pinned.includes(t.id) && (
                  <button className="mini" onClick={() => unpin(t.id)}>
                    ×
                  </button>
                )}
              </div>
              <Terminal id={t.id} live={snap.live.includes(t.id)} />
            </div>
          ))}
        </div>
      </main>

      {pizarraSeen && (
        <section className="pz-host island">
          <Suspense fallback={null}>
            <Pizarra active={view === "pizarra"} />
          </Suspense>
        </section>
      )}

      {chatOpen && <ChatPanel snap={snap} run={run} onHide={toggleChat} />}

      {modal === "settings" && <SettingsModal settings={snap.board.settings} onClose={() => setModal(null)} run={run} />}
      {modal === "assets" && <AssetsModal snap={snap} jobs={jobs} run={run} onClose={() => setModal(null)} />}
      {modal === "memory" && <MemoryModal onClose={() => setModal(null)} run={run} />}
      {modal === "stats" && <StatsModal snap={snap} onClose={() => setModal(null)} />}
      {modal === "night" && <NightModal snap={snap} run={run} onClose={() => setModal(null)} onReport={(p) => (setModal(null), setReport(p))} />}
      {report && <ReportModal path={report} run={run} onClose={() => setReport(null)} />}
      {review && tasks.some((t) => t.id === review) && (
        <ReviewModal task={tasks.find((t) => t.id === review)!} run={run} onClose={() => setReview(null)} />
      )}
    </div>
  );
}

type Run = (p: Promise<unknown>) => void;

/** Several agents for one difficulty, stored as "claude,codex". At least one stays chosen. */
function AgentPicks({ value, options, onChange }: { value: string; options: [string, string][]; onChange: (v: string) => void }) {
  const chosen = (value ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const toggle = (id: string) => {
    const next = chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id];
    if (next.length) onChange(next.join(","));
  };
  return (
    <div className="agent-picks">
      {options.map(([id, name]) => (
        <button key={id} type="button" className={chosen.includes(id) ? "on" : ""} title={name} onClick={() => toggle(id)}>
          {name.split(" — ")[0].split(" · ")[0]}
        </button>
      ))}
    </div>
  );
}

function ChatPanel({ snap, run, onHide }: { snap: Snapshot; run: Run; onHide: () => void }) {
  const live = snap.live.includes(CHAT);
  const [confirm, setConfirm] = useState(false);
  const state = !live ? tr("Cerrado") : snap.chat_busy ? tr("Trabajando…") : tr("Listo");
  return (
    <section className={"chat island" + (snap.chat_busy ? " busy" : "")}>
      <div className="tile-head">
        <span className={"dot " + (!live ? "s-cancelled" : snap.chat_busy ? "s-running" : "s-landed")} />
        <b>{tr("Orquestador")}</b>
        <span className="muted">Claude · {state}</span>
        <div className="spacer" />
        {!live && (
          <button className="mini primary" onClick={() => run(api.chatStart(false))}>
            {tr("Abrir")}
          </button>
        )}
        <button
          className={confirm ? "mini danger" : "mini ghost"}
          title={tr("Termina esta conversación y empieza otra desde cero")}
          onClick={() => (confirm ? (setConfirm(false), run(api.chatStart(true))) : setConfirm(true))}
          onMouseLeave={() => setConfirm(false)}
        >
          {confirm ? tr("¿Empezar de cero?") : tr("Nueva")}
        </button>
        <button className="mini ghost" onClick={onHide} title={tr("Ocultar (sigue abierto por detrás)")}>
          ×
        </button>
      </div>
      <p className="chat-hint muted small">
        {tr("Pídele cambios pequeños y los hace al momento en la rama principal. Lo grande lo reparte él al equipo.")}
      </p>
      <Terminal key={snap.board.chat_session || "chat"} id={CHAT} live={live} />
    </section>
  );
}

function Composer({ snap, run }: { snap: Snapshot; run: Run }) {
  const agentOptions = useAgentOptions();
  const [mode, setMode] = useState<"goal" | "task">("goal");
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [files, setFiles] = useState("");
  const [deps, setDeps] = useState<string[]>([]);
  const [agent, setAgent] = useState(snap.board.settings.default_agent);
  const open = snap.board.tasks.filter((t) => t.status !== "landed" && t.status !== "cancelled");

  const submit = () => {
    if (mode === "goal") {
      if (!text.trim()) return;
      run(api.plan(text.trim(), agent).then(() => setText("")));
    } else {
      if (!title.trim()) return;
      run(
        api
          .addTask({
            title: title.trim(),
            prompt: text.trim() || title.trim(),
            files: files.split(/[\s,]+/).filter(Boolean),
            deps,
            agent,
          })
          .then(() => {
            setTitle("");
            setText("");
            setFiles("");
            setDeps([]);
          }),
      );
    }
  };

  return (
    <section className="composer island">
      <div className="seg">
        <button className={mode === "goal" ? "on" : ""} onClick={() => setMode("goal")}>
          {tr("Objetivo")}
        </button>
        <button className={mode === "task" ? "on" : ""} onClick={() => setMode("task")}>
          {tr("Tarea suelta")}
        </button>
      </div>
      {mode === "task" && <input placeholder={tr("Título de la tarea")} value={title} onChange={(e) => setTitle(e.target.value)} />}
      <textarea
        rows={mode === "goal" ? 5 : 4}
        placeholder={
          mode === "goal"
            ? tr("¿Qué quieres conseguir? El orquestador lo dividirá en tareas para el equipo…")
            : tr("Instrucciones para el agente")
        }
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit();
        }}
      />
      {mode === "task" && (
        <>
          <input placeholder={tr("Archivos que toca (src/a.ts, src/lib/)")} value={files} onChange={(e) => setFiles(e.target.value)} />
          {open.length > 0 && (
            <div className="deps">
              <span className="muted">{tr("Después de:")}</span>
              {open.map((t) => (
                <label key={t.id} className={deps.includes(t.id) ? "chip on" : "chip"}>
                  <input
                    type="checkbox"
                    checked={deps.includes(t.id)}
                    onChange={(e) => setDeps((d) => (e.target.checked ? [...d, t.id] : d.filter((x) => x !== t.id)))}
                  />
                  {t.title}
                </label>
              ))}
            </div>
          )}
        </>
      )}
      <div className="row">
        <Dropdown value={agent} options={agentOptions} onChange={setAgent} />
        <button className="primary" onClick={submit} disabled={mode === "goal" && snap.planning}>
          {mode === "goal" ? (snap.planning ? tr("Planificando…") : tr("Repartir")) : tr("Añadir")}
        </button>
      </div>
    </section>
  );
}

function Needs({
  snap,
  run,
  onOpen,
  onReview,
  onReport,
}: {
  snap: Snapshot;
  run: Run;
  onOpen: (id: string) => void;
  onReview: (id: string) => void;
  onReport: (path: string) => void;
}) {
  return (
    <section className="needs island">
      <h3 className="label">
        {tr("Te necesita")} {snap.needs.length > 0 && <span className="badge">{snap.needs.length}</span>}
      </h3>
      {snap.needs.length === 0 && <p className="muted small">{tr("Nada pendiente. El equipo trabaja solo.")}</p>}
      {snap.needs.map((n) => {
        const task = snap.board.tasks.find((t) => t.id === n.task_id);
        return (
          <div className={`need k-${n.kind}`} key={n.id}>
            <p>{n.message}</p>
            <div className="row">
              {task && (task.status === "running" || task.status === "waiting") && (
                <>
                  <button className="mini" onClick={() => onOpen(task.id)}>
                    {tr("Ver terminal")}
                  </button>
                  <button className="mini" onClick={() => run(api.deliver(task.id))}>
                    {tr("Entregar")}
                  </button>
                </>
              )}
              {task && task.status === "review" && (
                <button className="mini primary" onClick={() => onReview(task.id)}>
                  {tr("Revisar")}
                </button>
              )}
              {n.kind === "report" && snap.board.unread_report && (
                <button className="mini primary" onClick={() => onReport(snap.board.unread_report!)}>
                  {tr("Ver informe")}
                </button>
              )}
              {task && task.status === "failed" && (
                <button className="mini" onClick={() => run(api.retry(task.id))}>
                  {tr("Reintentar")}
                </button>
              )}
              <div className="spacer" />
              <button className="mini ghost" onClick={() => run(api.dismiss(n.id))}>
                {tr("Descartar")}
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}

function Card({
  task: t,
  snap,
  jobs,
  run,
  onOpen,
  onReview,
}: {
  task: Task;
  snap: Snapshot;
  jobs: AssetJob[];
  run: Run;
  onOpen: () => void;
  onReview: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const agentOptions = useAgentOptions();
  const deps = t.deps.map((d) => snap.board.tasks.find((x) => x.id === d)).filter(Boolean) as Task[];
  const blocked = t.status === "pending" && deps.some((d) => d.status !== "landed");
  return (
    <div className={`card s-${t.status}`} onDoubleClick={onOpen}>
      <div className="card-top">
        <span className={`dot s-${t.status}`} />
        <span className="status">{STATUS_LABEL[t.status]}</span>
        {t.final_review && <span className="difficulty d-review">{tr("Revisión")}</span>}
        {t.difficulty && <span className={`difficulty d-${t.difficulty}`}>{DIFFICULTY_LABEL[t.difficulty] ?? t.difficulty}</span>}
        {t.status === "pending" || t.status === "failed" || t.status === "cancelled" ? (
          <div className="agent agent-pick" title={tr("Cambiar de agente")}>
            <Dropdown value={t.agent} options={agentOptions} onChange={(v) => run(api.setTaskAgent(t.id, v))} />
          </div>
        ) : (
          <span className="agent">{AGENTS[t.agent] ?? t.agent}</span>
        )}
      </div>
      <div className="card-title">{t.title}</div>
      {t.prompt && t.prompt !== t.title && <div className="card-prompt">{t.prompt}</div>}
      {t.files.length > 0 && (
        <div className="files">
          {t.files.slice(0, 5).map((f) => (
            <code key={f}>{f}</code>
          ))}
          {t.files.length > 5 && <code>+{t.files.length - 5}</code>}
        </div>
      )}
      {deps.length > 0 && (
        <div className={blocked ? "after blocked" : "after"}>{tr("tras")} {deps.map((d) => d.title).join(", ")}</div>
      )}
      {(t.note || t.attempts > 0) && (
        <div className="note">
          {t.attempts > 0 && <b>{tr("intento")} {t.attempts + 1} · </b>}
          {t.note}
        </div>
      )}
      <CardJobs jobs={jobs} />
      {(totalTokens(t.usage) > 0 || t.active_ms > 60000) && (
        <div className="usage">
          {totalTokens(t.usage) > 0 && <span>{tokens(totalTokens(t.usage))} tok</span>}
          {t.usage.cost > 0 && <span>{money(t.usage.cost)}</span>}
          {t.active_ms > 60000 && <span>{duration(t.active_ms)}</span>}
        </div>
      )}
      <div className="card-actions">
        {t.status === "review" && (
          <button className="mini primary" onClick={onReview}>
            {tr("Revisar")}
          </button>
        )}
        {(t.status === "delivered" || t.status === "landed") && (
          <button className="mini" onClick={onReview}>
            {tr("Cambios")}
          </button>
        )}
        {t.status !== "pending" && (
          <button className="mini" onClick={onOpen}>
            Terminal
          </button>
        )}
        {(t.status === "running" || t.status === "waiting") && (
          <button className="mini" onClick={() => run(api.deliver(t.id))}>
            {tr("Entregar")}
          </button>
        )}
        {(t.status === "failed" || t.status === "cancelled") && (
          <button className="mini" onClick={() => run(api.retry(t.id))}>
            {tr("Reintentar")}
          </button>
        )}
        <div className="spacer" />
        {(t.status === "pending" || t.status === "running" || t.status === "waiting") && (
          <button className="mini ghost" onClick={() => run(api.cancel(t.id))}>
            {tr("Cancelar")}
          </button>
        )}
        {t.status !== "running" && t.status !== "waiting" && t.status !== "landing" && (
          <button
            className={confirm ? "mini danger" : "mini ghost"}
            onClick={() => (confirm ? run(api.remove(t.id)) : setConfirm(true))}
            onMouseLeave={() => setConfirm(false)}
          >
            {confirm ? tr("¿Seguro?") : tr("Quitar")}
          </button>
        )}
      </div>
    </div>
  );
}

function SettingsModal({ settings, onClose, run }: { settings: Settings; onClose: () => void; run: Run }) {
  const agentOptions = useAgentOptions();
  const [ollama, setOllama] = useState<string[]>([]);
  useEffect(() => {
    api.ollamaModels().then(setOllama).catch(() => {});
  }, []);
  const [s, setS] = useState(settings);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS({ ...s, [k]: v });
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal island" onClick={(e) => e.stopPropagation()}>
        <h2>{tr("Ajustes del proyecto")}</h2>
        <label>
          {idiomaActual() === "es" ? "Idioma · Language" : "Language · Idioma"}
          <Dropdown
            value={idiomaActual()}
            options={[
              ["es", "Español"],
              ["en", "English"],
            ]}
            onChange={(v) => v !== idiomaActual() && run(cambiarIdioma(v as Idioma))}
          />
          <small>{tr("Se aplica a toda la aplicación, no solo a este proyecto. Al cambiarlo se recarga la ventana; los agentes siguen.")}</small>
        </label>
        <label>
          {tr("Agentes a la vez")}
          <input type="number" min={1} max={40} value={s.max_agents} onChange={(e) => set("max_agents", +e.target.value || 1)} />
        </label>
        <label>
          {tr("Agente por defecto")}
          <Dropdown value={s.default_agent} options={agentOptions} onChange={(v) => set("default_agent", v)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={s.auto_assign} onChange={(e) => set("auto_assign", e.target.checked)} />
          {tr("Repartir por dificultad")}
        </label>
        {s.auto_assign && (
          <div className="routing">
            {(
              [
                ["agent_easy", tr("Fáciles"), tr("tests, docs, textos, retoques")],
                ["agent_medium", tr("Medias"), tr("un componente, un endpoint")],
                ["agent_hard", tr("Difíciles"), tr("arquitectura, bugs, muchos archivos")],
              ] as const
            ).map(([k, name, hint]) => (
              <label key={k}>
                <span>
                  {name} <small>{hint}</small>
                </span>
                <AgentPicks value={s[k]} options={agentOptions} onChange={(v) => set(k, v)} />
              </label>
            ))}
            <small>
              {tr("El orquestador puntúa cada tarea al repartir un objetivo. Si marcas varios agentes en una dificultad, se reparten sus tareas: cada una va al que tenga menos trabajo. Si ninguno está disponible, la tarea va al agente que planifica. Puedes cambiar el agente de cualquier tarea pendiente desde su tarjeta.")}
            </small>
          </div>
        )}
        <label className="check">
          <input type="checkbox" checked={s.final_review} onChange={(e) => set("final_review", e.target.checked)} />
          {tr("Revisión final con Claude")}
        </label>
        <small className="muted">
          {tr("Cuando todas las tareas de un objetivo están integradas, Claude revisa el proyecto entero, busca errores (también entre las partes que hicieron agentes distintos) y los corrige.")}
        </small>
        <label className="check">
          <input type="checkbox" checked={s.chat_alerts} onChange={(e) => set("chat_alerts", e.target.checked)} />
          {tr("El orquestador te avisa")}
        </label>
        <small className="muted">
          {tr("Cuando termina un objetivo o algo falla, Colmena le pide al orquestador que te lo cuente y te proponga el siguiente paso (en cuanto esté libre y no estés escribiendo). El resto de novedades las recibe con tu siguiente mensaje.")}
        </small>
        <label className="check">
          <input type="checkbox" checked={s.desktop_alerts} onChange={(e) => set("desktop_alerts", e.target.checked)} />
          {tr("Avisos en el escritorio")}
        </label>
        <small className="muted">
          {tr("Si Colmena no está delante, te llega una notificación cuando termina un objetivo, algo falla o te necesita. Al pulsarla vuelves a Colmena.")}
        </small>
        <label className="check">
          <input type="checkbox" checked={s.discord} onChange={(e) => set("discord", e.target.checked)} />
          {tr("Mostrar Colmena en Discord")}
        </label>
        {s.discord && (
          <label className="check">
            <input type="checkbox" checked={s.discord_project} onChange={(e) => set("discord_project", e.target.checked)} />
            {tr("Enseñar también el nombre de este proyecto")}
          </label>
        )}
        <label className="check">
          <input type="checkbox" checked={s.auto_install} onChange={(e) => set("auto_install", e.target.checked)} />
          {tr("Instalar al terminar")}
        </label>
        {s.auto_install && (
          <label>
            {tr("Comando de instalación")}
            <input placeholder={tr("vacío: ./instalar.sh si el proyecto lo tiene")} value={s.install_cmd} onChange={(e) => set("install_cmd", e.target.value)} />
            <small>
              {tr("Cuando todas las tareas están integradas, Colmena lo ejecuta y te avisa. La revisión final de Claude se encarga de que el proyecto tenga un instalar.sh.")}
            </small>
          </label>
        )}
        <button className="mini" onClick={() => run(api.installNow())}>
          {tr("Instalar ahora")}
        </button>
        <label>
          {tr("Comando para jugar")}
          <input placeholder={tr("vacío: godot --path . en proyectos de Godot, o ./jugar.sh")} value={s.play_cmd} onChange={(e) => set("play_cmd", e.target.value)} />
          <small>{tr("Lo que abre el botón «Jugar», en la rama principal: siempre lo último integrado.")}</small>
        </label>
        <label>
          {tr("Comprobación tras cada integración")}
          <input placeholder={tr("npm test   (vacío: sin comprobación)")} value={s.check_cmd} onChange={(e) => set("check_cmd", e.target.value)} />
          <small>{tr("Si falla, Colmena revierte la integración y devuelve el trabajo al agente.")}</small>
        </label>
        <label>
          {tr("Intentos por tarea")}
          <input type="number" min={1} max={10} value={s.max_attempts} onChange={(e) => set("max_attempts", +e.target.value || 1)} />
        </label>
        <label>
          {tr("Modelo de OpenCode")}
          <input placeholder={tr("proveedor/modelo (vacío: el gratuito de OpenCode)")} value={s.opencode_model} onChange={(e) => set("opencode_model", e.target.value)} />
        </label>
        <label>
          {tr("Modelo de Codex")}
          <input placeholder={tr("vacío: el de ~/.codex/config.toml")} value={s.codex_model} onChange={(e) => set("codex_model", e.target.value)} />
          <small>{tr("Usa tu cuenta de ChatGPT. Si se queda sin uso, Colmena pasa sus tareas a Claude durante unas horas.")}</small>
        </label>
        <label>
          {tr("Modelo de Kilo")}
          <input placeholder={tr("vacío: kilo/kilo-auto/free (gratis)")} value={s.kilo_model} onChange={(e) => set("kilo_model", e.target.value)} />
          <small>{tr("Necesita la cuenta gratuita de Kilo (kilo account login). Los modelos que acaban en :free no gastan créditos.")}</small>
        </label>
        <label>
          {tr("Modelo local (Ollama)")}
          {ollama.length > 0 ? (
            <Dropdown
              value={s.ollama_model}
              options={(ollama.includes(s.ollama_model) ? ollama : [s.ollama_model, ...ollama]).map((m) => [m, m])}
              onChange={(v) => set("ollama_model", v)}
            />
          ) : (
            <input placeholder="gpt-oss-colmena:20b" value={s.ollama_model} onChange={(e) => set("ollama_model", e.target.value)} />
          )}
          <small>{tr("Para programar hace falta un modelo con herramientas (tool calling), como gpt-oss-colmena:20b (gpt-oss con 32k de contexto).")}</small>
        </label>
        <div className="row">
          <div className="spacer" />
          <button className="ghost" onClick={onClose}>
            {tr("Cerrar")}
          </button>
          <button
            className="primary"
            onClick={() => {
              run(api.updateSettings(s));
              onClose();
            }}
          >
            {tr("Guardar")}
          </button>
        </div>
      </div>
    </div>
  );
}

function MemoryModal({ onClose, run }: { onClose: () => void; run: Run }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    api.readMemory().then(setText);
  }, []);
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal wide island" onClick={(e) => e.stopPropagation()}>
        <h2>{tr("Memoria compartida")}</h2>
        <p className="muted small">
          {tr("Convenciones, decisiones y trampas. Los agentes la leen al empezar y apuntan aquí lo que aprenden.")}
        </p>
        <textarea className="mono" rows={18} value={text ?? ""} onChange={(e) => setText(e.target.value)} />
        <div className="row">
          <div className="spacer" />
          <button className="ghost" onClick={onClose}>
            {tr("Cerrar")}
          </button>
          <button
            className="primary"
            onClick={() => {
              if (text !== null) run(api.writeMemory(text));
              onClose();
            }}
          >
            {tr("Guardar")}
          </button>
        </div>
      </div>
    </div>
  );
}
