import type { Step } from "@humanizer/protocol";
import { X } from "lucide-react";
import { extensionLabel, kindOf } from "../lib/files.ts";
import type { Job } from "../lib/jobs.ts";
import { Result } from "./Result.tsx";

const KIND_BG = { word: "bg-kind-word", pdf: "bg-kind-pdf", open: "bg-kind-open", text: "bg-kind-text" } as const;

const STEPS: { step: Step; label: string }[] = [
  { step: "reecriture", label: "Réécriture" },
  { step: "relecture", label: "Relecture de fidélité" },
  { step: "fichier", label: "Fichier" },
];
const ORDER: Step[] = ["lecture", "reecriture", "relecture", "fichier"];

function Steps({ job }: { job: Job }) {
  const at = ORDER.indexOf(job.step);
  return (
    <ol className="flex flex-wrap gap-1.5" aria-label="Étapes">
      {STEPS.map(({ step, label }) => {
        const index = ORDER.indexOf(step);
        const state = index < at ? "done" : index === at && job.status === "running" ? "now" : "todo";
        return (
          <li
            key={step}
            aria-current={state === "now" ? "step" : undefined}
            className={
              state === "now"
                ? "rounded-pill bg-action px-2.5 py-1 text-xs font-medium text-on-color"
                : state === "done"
                  ? "rounded-pill bg-action-wash px-2.5 py-1 text-xs font-medium text-action-deep"
                  : "rounded-pill bg-fill px-2.5 py-1 text-xs font-medium text-ink-2"
            }
          >
            {label}
          </li>
        );
      })}
    </ol>
  );
}

function subtitle(job: Job) {
  if (job.status === "waiting") return "En attente";
  if (job.status === "error") return "Pas pu être traité";
  if (job.status === "done") return job.mode === "fautes" ? "Fautes corrigées" : "Relu et humanisé";
  return job.step === "lecture" ? "Lecture du document" : "En cours, environ une minute";
}

export function JobCard({ job, onDismiss }: { job: Job; onDismiss?: () => void }) {
  const kind = kindOf(job.name);
  const busy = job.status === "waiting" || job.status === "running";
  return (
    <article className="surface flex flex-col gap-3 rounded-card p-4" aria-busy={busy}>
      <header className="grid grid-cols-[2.5rem_minmax(0,1fr)_auto] items-center gap-x-3">
        <span
          aria-hidden
          className={`${KIND_BG[kind]} row-span-2 grid h-11.5 w-10 place-items-end justify-center rounded-[0.55rem] pb-1.5 text-[0.625rem] font-bold text-on-color`}
        >
          {job.name === "Texte collé" ? "TXT" : extensionLabel(job.name)}
        </span>
        <h2 className="truncate text-sm font-semibold">{job.name}</h2>
        {onDismiss && !busy ? (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={`Retirer ${job.name}`}
            className="row-span-2 grid size-11 place-items-center rounded-pill text-ink-3"
          >
            <X size={20} />
          </button>
        ) : (
          <span className="row-span-2" />
        )}
        <p className="text-xs text-ink-2">{subtitle(job)}</p>
      </header>
      {busy && (
        <>
          <div
            className="h-1.5 overflow-hidden rounded-pill bg-fill"
            role="progressbar"
            aria-label={`Avancement de ${job.name}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(job.progress * 100)}
          >
            <div className="bar-fill h-full rounded-pill bg-action" style={{ width: `${job.progress * 100}%` }} />
          </div>
          <Steps job={job} />
        </>
      )}
      {job.status === "error" && (
        <p role="alert" className="rounded-field bg-danger-wash px-3.5 py-2.5 text-sm text-removed">
          {job.error}
        </p>
      )}
      {job.result && <Result result={job.result} />}
    </article>
  );
}
