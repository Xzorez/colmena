import { idiomaActual, tr } from "./idioma";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";

export type Status =
  | "pending"
  | "running"
  | "waiting"
  | "review"
  | "delivered"
  | "landing"
  | "landed"
  | "failed"
  | "cancelled";

export interface Task {
  id: string;
  title: string;
  prompt: string;
  files: string[];
  deps: string[];
  agent: string;
  status: Status;
  attempts: number;
  base: string | null;
  note: string;
  created_at: number;
  delivered_at: number;
  usage: Usage;
  active_ms: number;
  review_reason: string;
  night: boolean;
  difficulty: string;
  handoff: boolean;
  final_review: boolean;
}

export interface Usage {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  cost: number;
  models: Record<string, { tokens: number; cost: number }>;
}

export interface Night {
  objectives: string[];
  agent: string;
  until: number;
  max_tasks: number;
  max_cost: number;
  started_at: number;
  start_cost: number;
  planned: number;
  tasks: string[];
}

export interface Settings {
  max_agents: number;
  default_agent: string;
  check_cmd: string;
  permission_mode: string;
  opencode_model: string;
  codex_model: string;
  kilo_model: string;
  ollama_model: string;
  max_attempts: number;
  review_mode: string;
  review_max_lines: number;
  auto_assign: boolean;
  agent_easy: string;
  agent_medium: string;
  agent_hard: string;
  final_review: boolean;
  auto_install: boolean;
  install_cmd: string;
  play_cmd: string;
  chat_alerts: boolean;
  desktop_alerts: boolean;
  discord: boolean;
  discord_project: boolean;
}

export interface Need {
  id: string;
  task_id: string | null;
  kind: string;
  message: string;
  at: number;
}

export interface Snapshot {
  project: string | null;
  branch: string | null;
  board: {
    tasks: Task[];
    settings: Settings;
    next_id: number;
    paused: boolean;
    night: Night | null;
    unread_report: string | null;
    chat_session: string;
  };
  needs: Need[];
  planning: boolean;
  landing: string | null;
  live: string[];
  log: { at: number; text: string }[];
  chat_busy: boolean;
  play_cmd: string | null;
  playing: boolean;
  assets_running: number;
}

/** A generation in progress, from .colmena/assets/progreso (colmena-asset writes it). */
export interface AssetJob {
  pid: number;
  tipo: "imagen" | "3d";
  ruta: string;
  prompt: string;
  tarea: string;
  inicio: number;
  fase: string;
  pct: number;
  estado: "trabajando" | "cola";
  restante: number | null;
}

export interface Asset {
  id: string;
  tipo: "imagen" | "3d" | "captura";
  ruta: string;
  archivo: string;
  prompt: string;
  tarea: string;
  fecha: number;
  vista?: string;
  concepto?: string;
  tam?: string;
  caras?: number;
  capturas?: string[];
  errores?: string[];
  commit?: string;
  etiqueta?: string;
}

export const api = {
  snapshot: () => invoke<Snapshot>("snapshot"),
  openProject: (path: string) => invoke<Snapshot>("open_project", { path }),
  projectState: (path: string) => invoke<"ready" | "not_repo" | "no_commits">("project_state", { path }),
  prepareProject: (path: string) => invoke("prepare_project", { path }),
  lastProject: () => invoke<string | null>("last_project"),
  plan: (objective: string, agent: string | null) => invoke("plan", { objective, agent }),
  addTask: (t: { title: string; prompt: string; files: string[]; deps: string[]; agent: string }) =>
    invoke<string>("add_task", t),
  updateSettings: (settings: Settings) => invoke("update_settings", { settings }),
  setTaskAgent: (id: string, agent: string) => invoke("set_task_agent", { id, agent }),
  installNow: () => invoke("install_now"),
  cancel: (id: string) => invoke("cancel_task", { id }),
  retry: (id: string) => invoke("retry_task", { id }),
  remove: (id: string) => invoke("remove_task", { id }),
  deliver: (id: string) => invoke("deliver_task", { id }),
  dismiss: (id: string) => invoke("dismiss_need", { id }),
  ptyWrite: (id: string, data: string) => invoke("pty_write", { id, data }),
  ptyResize: (id: string, cols: number, rows: number) => invoke("pty_resize", { id, cols, rows }),
  ptySnapshot: (id: string) => invoke<string>("pty_snapshot", { id }),
  taskDiff: (id: string) => invoke<string>("task_diff", { id }),
  approveReview: (id: string) => invoke("approve_review", { id }),
  rejectReview: (id: string, comment: string) => invoke("reject_review", { id, comment }),
  setPaused: (paused: boolean) => invoke("set_paused", { paused }),
  nightStart: (n: { objectives: string[]; agent: string; until: string; maxTasks: number; maxCost: number }) =>
    invoke("night_start", n),
  nightStop: () => invoke("night_stop"),
  reports: () => invoke<string[]>("reports"),
  readReport: (path: string) => invoke<string>("read_report", { path }),
  ollamaModels: () => invoke<string[]>("ollama_models"),
  play: () => invoke("play"),
  assetsList: () => invoke<Asset[]>("assets_list"),
  assetJobs: () => invoke<AssetJob[]>("asset_jobs"),
  pizarraRead: () => invoke<string>("pizarra_read"),
  pizarraWrite: (json: string) => invoke("pizarra_write", { json }),
  pizarraImage: (data: string) => invoke<string>("pizarra_image", { data }),
  pizarraFile: (name: string) => invoke<string>("pizarra_file", { name }),
  balanceTest: () => invoke<string>("balance_test"),
  capture: (note: string) => invoke("capture", { note }),
  assetStyle: () => invoke<string>("asset_style"),
  setAssetStyle: (text: string) => invoke("set_asset_style", { text }),
  assetData: (name: string) => invoke<string>("asset_data", { name }),
  assetGenerate: (a: { kind: string; prompt: string; path: string; opts: string[]; tag?: string }) => invoke("asset_generate", a),
  assetBatch: (kind: string, jobs: { prompt: string; path: string }[], opts: string[]) => invoke("asset_batch", { kind, jobs, opts }),
  stopPlay: () => invoke("stop_play"),
  chatStart: (fresh: boolean) => invoke("chat_start", { fresh }),
  readMemory: () => invoke<string>("read_memory"),
  writeMemory: (text: string) => invoke("write_memory", { text }),
};

type PtyListener = (data: string) => void;
const ptyListeners = new Map<string, Set<PtyListener>>();
listen<{ id: string; data: string }>("pty", (e) => {
  ptyListeners.get(e.payload.id)?.forEach((fn) => fn(e.payload.data));
});

export function onPty(id: string, fn: PtyListener): () => void {
  if (!ptyListeners.has(id)) ptyListeners.set(id, new Set());
  ptyListeners.get(id)!.add(fn);
  return () => ptyListeners.get(id)?.delete(fn);
}

export function onSnapshot(fn: (s: Snapshot) => void) {
  return listen<Snapshot>("snapshot", (e) => fn(e.payload));
}

/** Terminal id of the always-open orchestrator chat. */
export const CHAT = "orquestador"; // an id, never translated

export const AGENTS: Record<string, string> = {
  claude: "Claude Code",
  opencode: "OpenCode",
  kilo: "Kilo",
  codex: "Codex",
  local: "Local",
};

export interface AgentInfo {
  id: string;
  name: string;
  ready: boolean;
  hint: string;
  /** The command that installs it, if there is a single one. */
  install: string | null;
}

let agentsCache: Promise<AgentInfo[]> | null = null;
/** Agents with whether they can run now; refreshed at most every 15 s. */
export function agentsStatus(fresh = false): Promise<AgentInfo[]> {
  if (fresh || !agentsCache) {
    agentsCache = invoke<AgentInfo[]>("agents_status");
    setTimeout(() => (agentsCache = null), 15000);
  }
  return agentsCache;
}

/** Programs Colmena itself cannot work without. */
export const systemCheck = () => invoke<AgentInfo[]>("system_check");

export function useAgentOptions(): [string, string][] {
  const [list, setList] = useState<AgentInfo[]>([]);
  useEffect(() => {
    agentsStatus().then(setList);
  }, []);
  if (list.length === 0) return Object.entries(AGENTS);
  return list.map((a) => [a.id, a.ready ? a.name : `${a.name} — ${a.hint}`]);
}

export const DIFFICULTY_LABEL: Record<string, string> = {
  easy: tr("Fácil"),
  medium: tr("Media"),
  hard: tr("Difícil"),
};

export const STATUS_LABEL: Record<Status, string> = {
  pending: tr("Pendiente"),
  running: tr("Trabajando"),
  waiting: tr("Te espera"),
  review: tr("Por revisar"),
  delivered: tr("Entregada"),
  landing: tr("Integrando"),
  landed: tr("Integrada"),
  failed: tr("Fallida"),
  cancelled: tr("Cancelada"),
};

export const tokens = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n >= 1e3 ? `${Math.round(n / 1e3)} k` : `${n}`;
export const money = (n: number) => {
  const s = n < 0.01 && n > 0 ? "<0.01" : n.toFixed(2);
  return idiomaActual() === "en" ? `$${s}` : `${s.replace(".", ",")} $`;
};
export const duration = (ms: number) => {
  const m = Math.round(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
};
export const totalTokens = (u: Usage) => u.input + u.output + u.cache_read + u.cache_write;
