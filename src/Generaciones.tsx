import { useEffect, useState } from "react";
import { api, AssetJob } from "./api";

/** Generations in progress (images and 3D models), from agents or the gallery. Polled: they are
 *  written by colmena-asset processes Colmena does not own, so there is no event for them. */
export function useAssetJobs(enabled: boolean) {
  const [jobs, setJobs] = useState<AssetJob[]>([]);
  useEffect(() => {
    if (!enabled) {
      setJobs([]);
      return;
    }
    let alive = true;
    const tick = () =>
      api
        .assetJobs()
        .then((j) => alive && setJobs(j))
        .catch(() => alive && setJobs([]));
    tick();
    const t = setInterval(tick, 2000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [enabled]);
  return jobs;
}

const KIND = { imagen: "Imagen", "3d": "Modelo 3D" } as const;

export function jobName(j: AssetJob) {
  return j.ruta ? j.ruta.split("/").pop()! : j.prompt.slice(0, 40) || KIND[j.tipo];
}

function remaining(s: number | null | undefined) {
  if (s == null) return "";
  if (s <= 3) return "casi";
  return s < 60 ? `~${s} s` : `~${Math.round(s / 60)} min`;
}

export function JobBar({ j }: { j: AssetJob }) {
  return (
    <div className={"job-bar" + (j.estado === "cola" ? " queued" : "")}>
      <div style={{ width: `${Math.max(3, j.pct)}%` }} />
    </div>
  );
}

/** Header pill next to «Galería»: how many are running and the average progress. */
export function JobsPill({ jobs, onOpen }: { jobs: AssetJob[]; onOpen: () => void }) {
  if (!jobs.length) return null;
  const pct = Math.round(jobs.reduce((n, j) => n + j.pct, 0) / jobs.length);
  const title = jobs
    .map((j) => `${KIND[j.tipo]} ${jobName(j)}${j.tarea ? ` (${j.tarea})` : ""}: ${j.pct}% · ${j.fase}`)
    .join("\n");
  return (
    <button className="ghost jobs-pill" onClick={onOpen} title={title}>
      <span className="spinner" />
      {jobs.length === 1 ? `Generando ${KIND[jobs[0].tipo].toLowerCase()}` : `Generando ${jobs.length}`} · {pct}%
      <JobBar j={{ ...jobs[0], pct, estado: jobs.every((j) => j.estado === "cola") ? "cola" : "trabajando" }} />
    </button>
  );
}

/** One line per job, for the top of the gallery. */
export function JobsList({ jobs }: { jobs: AssetJob[] }) {
  if (!jobs.length) return null;
  return (
    <div className="jobs">
      <h4 className="label">Generando ahora</h4>
      {jobs.map((j) => (
        <div className="job" key={j.pid + ":" + j.inicio} title={j.prompt}>
          <span className={"difficulty " + (j.tipo === "3d" ? "d-hard" : "d-easy")}>{j.tipo === "3d" ? "3D" : "Imagen"}</span>
          <code>{jobName(j)}</code>
          <span className="muted small">{j.tarea === "orquestador" ? "orquestador" : j.tarea ? `tarea ${j.tarea}` : "desde la galería"}</span>
          <span className="muted small job-phase">{j.fase}</span>
          <div className="spacer" />
          <span className="small">{j.pct}%</span>
          <span className="muted small">{j.estado === "cola" ? "en cola" : remaining(j.restante)}</span>
          <JobBar j={j} />
        </div>
      ))}
    </div>
  );
}

/** Compact line on a task card while its agent is generating something. */
export function CardJobs({ jobs }: { jobs: AssetJob[] }) {
  if (!jobs.length) return null;
  return (
    <div className="card-jobs">
      {jobs.map((j) => (
        <div key={j.pid + ":" + j.inicio} title={`${j.fase}\n${j.prompt}`}>
          <span className="small">
            {j.tipo === "3d" ? "Modelo 3D" : "Imagen"} <code>{jobName(j)}</code> · {j.pct}%
            {j.estado === "cola" && " · en cola"}
          </span>
          <JobBar j={j} />
        </div>
      ))}
    </div>
  );
}
