import { AnimatePresence, motion, useTransform } from "motion/react";
import type { Job } from "../lib/jobs.ts";
import { within } from "../lib/progress.ts";
import { Sheet } from "./Sheet.tsx";
import { StepTrack } from "./StepTrack.tsx";
import { useShownProgress } from "./useShownProgress.ts";

const PASS = { reecriture: "Réécriture", relecture: "Relecture de fidélité" } as const;
const DOT = { reecriture: "bg-action", relecture: "bg-review" } as const;

/** Where the treatment is, in words: the same sentence is read out by the progress bar. */
function label(job: Job) {
  if (job.status === "waiting") return "En attente de son tour";
  if (job.step === "lecture") return "Lecture du document";
  if (job.step === "fichier") return "Mise en forme du fichier";
  if (!job.total) return PASS[job.step];
  const at = Math.min(job.total, Math.floor(within(job.step, job.progress) * job.total) + 1);
  return `${PASS[job.step]} · paragraphe ${at} sur ${job.total}`;
}

/** The last changes spotted, newest on top, sliding in as the model writes them. */
function Ticker({ job }: { job: Job }) {
  const found = job.found ?? [];
  const last = found.slice(-3).reverse();
  return (
    <ul aria-live="polite" aria-relevant="additions" className="flex min-h-[4.75rem] flex-col gap-1">
      <AnimatePresence initial={false} mode="popLayout">
        {last.map((change) => (
          <motion.li
            key={change.n}
            layout
            initial={{ opacity: 0, y: 14, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            transition={{ type: "spring", bounce: 0.35, duration: 0.5 }}
            className="flex items-center gap-2 truncate text-xs text-ink-2"
          >
            <span aria-hidden className={`size-1.5 shrink-0 rounded-pill ${DOT[change.step]}`} />
            <span className="truncate">{change.reason}</span>
          </motion.li>
        ))}
      </AnimatePresence>
    </ul>
  );
}

/** The job at work: its sheet being scanned, a big live percentage, the step in words, and the changes as they come. */
export function LiveProgress({ job }: { job: Job }) {
  const { shown, pass } = useShownProgress(job);
  const percent = useTransform(shown, (value) => Math.floor(value * 100));
  const count = job.found?.length ?? 0;
  const text = label(job);
  return (
    // A container, so the layout follows the card: three columns in a lone desktop card, two in a pair or on a phone.
    <div className="@container flex flex-col gap-4">
      <div className="grid grid-cols-[auto_minmax(0,1fr)] grid-rows-[auto_1fr] gap-x-4 sm:gap-x-5 @2xl:grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)]">
        <div className="row-span-2">
          <Sheet
            total={job.total}
            found={job.found ?? []}
            step={job.step}
            pass={pass}
            idle={job.status === "waiting"}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1 pt-1">
          <p
            aria-hidden
            className="flex items-baseline text-[3rem] leading-none font-semibold tracking-tight tabular-nums @2xl:text-[4.5rem]"
          >
            <motion.span>{percent}</motion.span>
            <span className="ms-0.5 text-lg font-medium text-ink-2">%</span>
          </p>
          <p className="text-sm font-medium text-ink">{text}</p>
          <p className="mb-2 text-xs text-ink-2">
            {count === 0
              ? "Aucun changement pour l'instant"
              : `${count} ${count > 1 ? "changements repérés" : "changement repéré"}`}
          </p>
        </div>
        <div className="flex min-w-0 flex-col gap-2 @2xl:col-start-3 @2xl:row-span-2 @2xl:row-start-1 @2xl:rounded-field @2xl:bg-on-color/60 @2xl:p-4">
          <h3 className="hidden text-xs font-semibold text-ink-2 @2xl:block">Derniers changements</h3>
          <Ticker job={job} />
        </div>
      </div>
      <div
        role="progressbar"
        aria-label={`Avancement de ${job.name}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(job.progress * 100)}
        aria-valuetext={`${Math.round(job.progress * 100)} %, ${text}`}
      >
        <StepTrack step={job.step} running={job.status === "running"} shown={shown} />
      </div>
    </div>
  );
}
