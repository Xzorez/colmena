import { tr, locale } from "./idioma";
import { useEffect, useMemo, useState } from "react";
import { api, AGENTS, Snapshot, Task, tokens, money, duration, totalTokens, useAgentOptions } from "./api";
import { Dropdown } from "./Dropdown";

type Run = (p: Promise<unknown>) => void;

function Modal({ title, wide, onClose, children }: { title: string; wide?: boolean; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className={"modal island" + (wide ? " wide" : "")} onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <h2>{title}</h2>
          <div className="spacer" />
          <button className="mini ghost" onClick={onClose}>
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ stats

function group(tasks: Task[], key: (t: Task) => string) {
  const map = new Map<string, { tokens: number; cost: number; ms: number; n: number }>();
  for (const t of tasks) {
    const k = key(t);
    const g = map.get(k) ?? { tokens: 0, cost: 0, ms: 0, n: 0 };
    g.tokens += totalTokens(t.usage);
    g.cost += t.usage.cost;
    g.ms += t.active_ms;
    g.n += 1;
    map.set(k, g);
  }
  return [...map.entries()].sort((a, b) => b[1].cost - a[1].cost || b[1].tokens - a[1].tokens);
}

export function StatsModal({ snap, onClose }: { snap: Snapshot; onClose: () => void }) {
  const tasks = snap.board.tasks;
  const total = tasks.reduce(
    (a, t) => ({
      input: a.input + t.usage.input,
      output: a.output + t.usage.output,
      cache: a.cache + t.usage.cache_read + t.usage.cache_write,
      cost: a.cost + t.usage.cost,
      ms: a.ms + t.active_ms,
    }),
    { input: 0, output: 0, cache: 0, cost: 0, ms: 0 },
  );
  const models = useMemo(() => {
    const m = new Map<string, { tokens: number; cost: number }>();
    for (const t of tasks)
      for (const [name, u] of Object.entries(t.usage.models ?? {})) {
        const g = m.get(name) ?? { tokens: 0, cost: 0 };
        g.tokens += u.tokens;
        g.cost += u.cost;
        m.set(name, g);
      }
    return [...m.entries()].sort((a, b) => b[1].cost - a[1].cost || b[1].tokens - a[1].tokens);
  }, [tasks]);
  const byAgent = group(tasks, (t) => AGENTS[t.agent] ?? t.agent);
  const landed = tasks.filter((t) => t.status === "landed").length;

  return (
    <Modal title={tr("Estadísticas del proyecto")} wide onClose={onClose}>
      <div className="kpis">
        <div>
          <span>{tr("Coste equivalente API")}</span>
          <b>{money(total.cost)}</b>
        </div>
        <div>
          <span>Tokens</span>
          <b>{tokens(total.input + total.output + total.cache)}</b>
          <small>
            {tokens(total.input)} {tr("entrada ·")} {tokens(total.output)} {tr("salida ·")} {tokens(total.cache)} {tr("caché")}
          </small>
        </div>
        <div>
          <span>{tr("Trabajo de agentes")}</span>
          <b>{duration(total.ms)}</b>
        </div>
        <div>
          <span>{tr("Tareas integradas")}</span>
          <b>
            {landed}/{tasks.length}
          </b>
          {landed > 0 && <small>{money(total.cost / landed)} {tr("por tarea integrada")}</small>}
        </div>
      </div>
      <p className="muted small">
        {tr("Leído de los registros de cada agente. Con suscripción (Claude Pro/Max) no pagas esto: es lo que costaría por API. Los modelos gratuitos y locales cuentan 0 $.")}
      </p>
      <div className="stats-grid">
        <section>
          <h3 className="label">{tr("Por agente")}</h3>
          <table>
            <tbody>
              {byAgent.map(([k, g]) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td>{g.n} {tr("tareas")}</td>
                  <td>{tokens(g.tokens)}</td>
                  <td>{duration(g.ms)}</td>
                  <td className="num">{money(g.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section>
          <h3 className="label">{tr("Por modelo")}</h3>
          <table>
            <tbody>
              {models.length === 0 && (
                <tr>
                  <td className="muted">{tr("Sin datos todavía")}</td>
                </tr>
              )}
              {models.map(([k, g]) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td>{tokens(g.tokens)}</td>
                  <td className="num">{money(g.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
      <section>
        <h3 className="label">{tr("Por tarea")}</h3>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>{tr("Tarea")}</th>
                <th>{tr("Agente")}</th>
                <th>Tokens</th>
                <th>{tr("Tiempo")}</th>
                <th className="num">{tr("Coste")}</th>
              </tr>
            </thead>
            <tbody>
              {[...tasks]
                .sort((a, b) => b.usage.cost - a.usage.cost || totalTokens(b.usage) - totalTokens(a.usage))
                .map((t) => (
                  <tr key={t.id}>
                    <td>
                      <span className={`dot s-${t.status}`} /> {t.title}
                      {t.night && <span className="muted"> {tr("· noche")}</span>}
                    </td>
                    <td>{AGENTS[t.agent] ?? t.agent}</td>
                    <td>{tokens(totalTokens(t.usage))}</td>
                    <td>{duration(t.active_ms)}</td>
                    <td className="num">{money(t.usage.cost)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </section>
    </Modal>
  );
}

// ------------------------------------------------------------ night shift

const clock = (s: number) => new Date(s * 1000).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });

export function NightModal({ snap, run, onClose, onReport }: { snap: Snapshot; run: Run; onClose: () => void; onReport: (p: string) => void }) {
  const night = snap.board.night;
  const agentOptions = useAgentOptions();
  const [text, setText] = useState("");
  const [agent, setAgent] = useState(snap.board.settings.default_agent);
  const [until, setUntil] = useState("07:00");
  const [maxCost, setMaxCost] = useState("0");
  const [maxTasks, setMaxTasks] = useState("0");
  const [reports, setReports] = useState<string[]>([]);
  useEffect(() => {
    api.reports().then(setReports).catch(() => {});
  }, [night]);

  if (night) {
    const spent = snap.board.tasks.reduce((a, t) => a + t.usage.cost, 0) - night.start_cost;
    const mine = snap.board.tasks.filter((t) => night.tasks.includes(t.id));
    return (
      <Modal title={tr("Turno de noche en marcha")} onClose={onClose}>
        <div className="kpis">
          <div>
            <span>{tr("Hasta")}</span>
            <b>{clock(night.until)}</b>
            <small>{tr("desde las")} {clock(night.started_at)}</small>
          </div>
          <div>
            <span>{tr("Gastado")}</span>
            <b>{money(Math.max(0, spent))}</b>
            <small>{night.max_cost > 0 ? tr("de {0}", money(night.max_cost)) : tr("sin límite")}</small>
          </div>
          <div>
            <span>{tr("Tareas")}</span>
            <b>
              {mine.filter((t) => t.status === "landed").length}/{mine.length}
            </b>
            <small>{tr("integradas")}{night.max_tasks > 0 ? tr(" · máx. {0}", night.max_tasks) : ""}</small>
          </div>
        </div>
        <ol className="objectives">
          {night.objectives.map((o, k) => (
            <li key={k} className={k < night.planned ? "done" : ""}>
              {o}
            </li>
          ))}
        </ol>
        <p className="muted small">
          {tr("Al acabar, Colmena para a los agentes que sigan trabajando, se pone en pausa y te deja un informe. Nunca hace push ni despliega.")}
        </p>
        <div className="row">
          <div className="spacer" />
          <button className="danger" onClick={() => run(api.nightStop().then(onClose))}>
            {tr("Terminar ahora")}
          </button>
        </div>
      </Modal>
    );
  }

  const objectives = text.split("\n").map((l) => l.trim()).filter(Boolean);
  return (
    <Modal title={tr("Turno de noche")} onClose={onClose}>
      <p className="muted small">
        {tr("Deja objetivos y un límite. El orquestador los reparte uno tras otro mientras duermes; el primer límite que se alcance termina la noche y por la mañana tienes un informe.")}
      </p>
      <label>
        {tr("Objetivos (uno por línea)")}
        <textarea rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder={tr("Añadir tests a la API del carrito\nTraducir la web al inglés")} />
      </label>
      <div className="form-grid">
        <label>
          {tr("Agente")}
          <Dropdown value={agent} options={agentOptions} onChange={setAgent} />
        </label>
        <label>
          {tr("Parar a las")}
          <input type="time" value={until} onChange={(e) => setUntil(e.target.value)} />
        </label>
        <label>
          {tr("Presupuesto (equivalente API, $)")}
          <input type="number" min={0} step={0.5} value={maxCost} onChange={(e) => setMaxCost(e.target.value)} />
          <small>{tr("0 = sin límite")}</small>
        </label>
        <label>
          {tr("Máximo de tareas")}
          <input type="number" min={0} value={maxTasks} onChange={(e) => setMaxTasks(e.target.value)} />
          <small>{tr("0 = sin límite")}</small>
        </label>
      </div>
      <p className="muted small">
        {tr("Los agentes no se paran a pedir permiso durante la noche: Claude trabaja en modo automático y los demás, sin supervisión.")}
      </p>
      <div className="row">
        {reports.length > 0 && (
          <Dropdown value="" options={[["", tr("Informes anteriores")], ...reports.map((r) => [r, r.split("/").pop()!.replace(".md", "")] as [string, string])]} onChange={(v) => v && onReport(v)} />
        )}
        <div className="spacer" />
        <button
          className="primary"
          disabled={objectives.length === 0}
          onClick={() =>
            run(
              api
                .nightStart({ objectives, agent, until, maxTasks: Number(maxTasks) || 0, maxCost: Number(maxCost) || 0 })
                .then(onClose),
            )
          }
        >
          {tr("Empezar la noche")}
        </button>
      </div>
    </Modal>
  );
}

/** Tiny Markdown: headings, lists, bold. Enough for Colmena's own reports. */
function Markdown({ text }: { text: string }) {
  const inline = (s: string) =>
    s.split(/(\*\*[^*]+\*\*)/g).map((p, k) => (p.startsWith("**") ? <b key={k}>{p.slice(2, -2)}</b> : p));
  return (
    <div className="md">
      {text.split("\n").map((l, k) => {
        if (l.startsWith("# ")) return <h1 key={k}>{l.slice(2)}</h1>;
        if (l.startsWith("## ")) return <h3 key={k} className="label">{l.slice(3)}</h3>;
        if (l.startsWith("- ")) return <div key={k} className="md-li">{inline(l.slice(2))}</div>;
        if (/^\d+\. /.test(l)) return <div key={k} className="md-li num">{inline(l)}</div>;
        if (!l.trim()) return <div key={k} className="md-gap" />;
        return <p key={k}>{inline(l)}</p>;
      })}
    </div>
  );
}

export function ReportModal({ path, onClose, run }: { path: string; onClose: () => void; run: Run }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    run(api.readReport(path).then(setText));
  }, [path]);
  return (
    <Modal title={tr("Informe de la noche")} wide onClose={onClose}>
      {text === null ? <p className="muted">{tr("Cargando…")}</p> : <Markdown text={text} />}
    </Modal>
  );
}

// ---------------------------------------------------------------- review

export function ReviewModal({ task, run, onClose }: { task: Task; run: Run; onClose: () => void }) {
  const [diff, setDiff] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  useEffect(() => {
    api.taskDiff(task.id).then(setDiff).catch((e) => setDiff(String(e)));
  }, [task.id]);
  const lines = useMemo(() => (diff ?? "").split("\n"), [diff]);
  const pending = task.status === "review";
  return (
    <Modal title={tr("Revisar · {0}", task.title)} wide onClose={onClose}>
      {task.review_reason && <p className="review-why">{tr("Colmena la paró porque")} {task.review_reason}.</p>}
      <pre className="diff">
        {diff === null
          ? tr("Cargando el diff…")
          : lines.map((l, k) => {
              const cls = l.startsWith("+++") || l.startsWith("---") || l.startsWith("diff ") || l.startsWith("index ")
                ? "d-file"
                : l.startsWith("+")
                  ? "d-add"
                  : l.startsWith("-")
                    ? "d-del"
                    : l.startsWith("@@")
                      ? "d-hunk"
                      : "";
              return (
                <div key={k} className={cls}>
                  {l || " "}
                </div>
              );
            })}
      </pre>
      {pending && (
        <>
          <textarea rows={3} placeholder={tr("Si pides cambios, explica qué debe cambiar el agente…")} value={comment} onChange={(e) => setComment(e.target.value)} />
          <div className="row">
            <div className="spacer" />
            <button disabled={!comment.trim()} onClick={() => run(api.rejectReview(task.id, comment).then(onClose))}>
              {tr("Pedir cambios")}
            </button>
            <button className="primary" onClick={() => run(api.approveReview(task.id).then(onClose))}>
              {tr("Aprobar e integrar")}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
