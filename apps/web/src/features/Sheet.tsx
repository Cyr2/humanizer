import type { Step } from "@humanizer/protocol";
import { type MotionValue, motion, useTransform } from "motion/react";
import type { Found } from "../lib/jobs.ts";

/** More rows than this and the lines turn to noise at this size: long documents share rows. */
const MAX_ROWS = 28;
const UNKNOWN_ROWS = 20;

/** A width that looks like a line of text, the same for a given row on every render. */
const widthOf = (row: number) => (row % 5 === 4 ? 38 + ((row * 17) % 25) : 72 + ((row * 37 + 11) % 27));

const HIT_LINE = { reecriture: "bg-action/55", relecture: "bg-review/60" } as const;
const HIT_DOT = { reecriture: "bg-action", relecture: "bg-review" } as const;

/**
 * The document in miniature: one line per paragraph, a scanner sweeping down at the current pass's progress, and a
 * mark popping on each line the model changes. Decorative: the figures are given in words next to it.
 */
export function Sheet({
  total,
  found,
  step,
  pass,
  idle,
}: {
  total?: number;
  found: Found[];
  step: Step;
  pass: MotionValue<number>;
  idle: boolean;
}) {
  const rows = total ? Math.min(Math.max(total, 1), MAX_ROWS) : UNKNOWN_ROWS;
  const rowOf = (id: number) => (total ? Math.min(rows - 1, Math.floor((id * rows) / total)) : 0);
  const hits = new Map(found.map((change) => [rowOf(change.id), change.step]));
  const y = useTransform(pass, (value) => `${value * 100}%`);
  const scanning = !idle && (step === "reecriture" || step === "relecture");
  return (
    <div
      aria-hidden
      data-pass={step}
      className={`sheet relative flex h-44 w-32 shrink-0 flex-col justify-evenly overflow-hidden rounded-[0.625rem] px-3.5 py-3 sm:w-36 @2xl:h-52 @2xl:w-40 ${idle ? "opacity-60" : ""}`}
    >
      {scanning && (
        <motion.div className="absolute inset-0 origin-top bg-[var(--scan-wash)]" style={{ scaleY: pass }} />
      )}
      {Array.from({ length: rows }, (_, row) => {
        const hit = hits.get(row);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows are fixed slots of the sheet.
          <div key={row} className="relative h-[3px]" style={{ width: `${widthOf(row)}%` }}>
            <div className={`sheet-line h-full rounded-pill ${hit ? HIT_LINE[hit] : "bg-line"}`} />
            {hit && (
              <motion.span
                className={`absolute top-1/2 -right-2.5 size-1.5 -translate-y-1/2 rounded-pill ${HIT_DOT[hit]}`}
                initial={{ scale: 0, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ type: "spring", bounce: 0.6, duration: 0.5 }}
              />
            )}
          </div>
        );
      })}
      {scanning && (
        <motion.div className="pointer-events-none absolute inset-0" style={{ y }}>
          <div className="scan-trail absolute inset-x-0 top-0" />
          <div className="scan-beam absolute inset-x-0 top-0" />
        </motion.div>
      )}
    </div>
  );
}
