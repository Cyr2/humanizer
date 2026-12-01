import { X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { extensionLabel, kindOf } from "../lib/files.ts";
import type { Job } from "../lib/jobs.ts";
import { LiveProgress } from "./LiveProgress.tsx";
import { Result } from "./Result.tsx";

const KIND_BG = { word: "bg-kind-word", pdf: "bg-kind-pdf", open: "bg-kind-open", text: "bg-kind-text" } as const;

const SWAP = { type: "spring", bounce: 0.25, duration: 0.55 } as const;

function subtitle(job: Job) {
  if (job.status === "waiting") return "En attente";
  if (job.status === "error") return "Pas pu être traité";
  if (job.status === "done") return job.mode === "fautes" ? "Fautes corrigées" : "Relu et humanisé";
  return job.mode === "fautes" ? "Correction des fautes" : "Relecture et humanisation";
}

export function JobCard({ job, onDismiss }: { job: Job; onDismiss?: () => void }) {
  const kind = kindOf(job.name);
  const busy = job.status === "waiting" || job.status === "running";
  // Only a document you watched being treated celebrates its end; the history opens quietly.
  const [watched] = useState(busy);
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
      <AnimatePresence mode="wait" initial={false}>
        {busy && (
          <motion.div key="live" exit={{ opacity: 0, scale: 0.97 }} transition={{ duration: 0.2 }}>
            <LiveProgress job={job} />
          </motion.div>
        )}
        {job.status === "error" && (
          <motion.p
            key="error"
            role="alert"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={SWAP}
            className="rounded-field bg-danger-wash px-3.5 py-2.5 text-sm text-removed"
          >
            {job.error}
          </motion.p>
        )}
        {job.result && (
          <motion.div key="result" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={SWAP}>
            <Result result={job.result} celebrate={watched} />
          </motion.div>
        )}
      </AnimatePresence>
    </article>
  );
}
