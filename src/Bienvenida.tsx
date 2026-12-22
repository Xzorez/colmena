import { type ReactNode, useEffect, useState } from "react";
import { type AgentInfo, agentsStatus, systemCheck } from "./api";
import { cambiarIdioma, idiomaActual, tr } from "./idioma";

/** What each agent is for, and how to sign in once it is installed. */
const ABOUT: Record<string, { what: string; login?: string }> = {
  claude: { what: tr("Recomendado: el chat del orquestador y la revisión final lo necesitan. Usa tu cuenta de Claude."), login: "claude" },
  codex: { what: tr("Usa tu cuenta de ChatGPT."), login: "codex login" },
  opencode: { what: tr("Tiene modelos gratuitos.") },
  kilo: { what: tr("Tiene modelos gratuitos, con una cuenta gratuita."), login: "kilo account login" },
  local: { what: tr("Modelos en tu propio ordenador. Necesita OpenCode, Ollama y una gráfica con bastante memoria.") },
};

function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="setup-cmd">
      <code>{text}</code>
      <button
        className="mini"
        onClick={() =>
          navigator.clipboard.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
        }
      >
        {copied ? tr("Copiado") : tr("Copiar")}
      </button>
    </div>
  );
}

/** Shown while no project is open: what is installed, what is missing, and what to know before starting. */
export default function Bienvenida({ brand, error, onOpen }: { brand: ReactNode; error: string | null; onOpen: () => void }) {
  const [agents, setAgents] = useState<AgentInfo[] | null>(null);
  const [missing, setMissing] = useState<AgentInfo[]>([]);
  const [checking, setChecking] = useState(false);

  const check = (fresh: boolean) => {
    setChecking(true);
    Promise.all([agentsStatus(fresh), systemCheck()])
      .then(([a, s]) => {
        setAgents(a);
        setMissing(s.filter((x) => !x.ready));
      })
      .catch(() => setAgents([]))
      .finally(() => setChecking(false));
  };
  useEffect(() => check(false), []);

  const ready = agents?.some((a) => a.ready) ?? false;
  const blocked = !ready || missing.length > 0;
  return (
    <div className="welcome">
      <div className="welcome-card island">
        <button className="mini ghost setup-lang" onClick={() => cambiarIdioma(idiomaActual() === "es" ? "en" : "es")}>
          {idiomaActual() === "es" ? "English" : "Español"}
        </button>
        <div className="brand big">{brand}</div>
        <p>
          {tr("Tu equipo de agentes de programación. Das un objetivo, el orquestador lo reparte en tareas y cada agente trabaja en su propia rama. Colmena integra el trabajo, lo comprueba y te deja el push a ti.")}
        </p>

        <section className="setup">
          <header>
            <h3 className="label">{tr("Tus agentes")}</h3>
            <button className="mini" disabled={checking} onClick={() => check(true)}>
              {checking ? tr("Comprobando…") : tr("Volver a comprobar")}
            </button>
          </header>
          {missing.map((m) => (
            <div key={m.id} className="setup-row">
              <span className="dot s-failed" />
              <div>
                <b>{m.name}</b> <span className="setup-state">{tr("falta y es imprescindible")}</span>
                <small>{m.hint}</small>
              </div>
            </div>
          ))}
          {agents?.map((a) => (
            <div key={a.id} className="setup-row">
              <span className={`dot ${a.ready ? "s-landed" : "s-pending"}`} />
              <div>
                <b>{a.name}</b> <span className="setup-state">{a.ready ? tr("instalado") : tr("sin instalar")}</span>
                <small>{ABOUT[a.id]?.what}</small>
                {a.ready && ABOUT[a.id]?.login && (
                  <small>
                    {tr("Si es la primera vez, inicia sesión en una terminal con")} <code>{ABOUT[a.id].login}</code>
                  </small>
                )}
                {!a.ready && (a.install ? <Command text={a.install} /> : <small>{a.hint}</small>)}
              </div>
            </div>
          ))}
          {agents && !ready && <p className="setup-need">{tr("Instala al menos un agente para empezar. Con Claude Code tienes todas las funciones.")}</p>}
        </section>

        <p className="setup-warn">
          <b>{tr("Antes de empezar:")}</b>{" "}
          {tr("los agentes ejecutan órdenes en tu ordenador sin preguntarte y pueden tocar todo lo que puede tu usuario. Abre solo proyectos de confianza y con tu trabajo guardado en git.")}
        </p>
        <button className="primary" disabled={blocked} onClick={onOpen}>
          {tr("Abrir un proyecto")}
        </button>
        {error && <div className="error">{error}</div>}
      </div>
    </div>
  );
}
