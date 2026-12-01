import type { Step } from "@humanizer/protocol";
import { Check } from "lucide-react";
import { type MotionValue, motion, useTransform } from "motion/react";
import { within } from "../lib/progress.ts";

export const STEPS: { step: Step; label: string }[] = [
  { step: "lecture", label: "Lecture" },
  { step: "reecriture", label: "Réécriture" },
  { step: "relecture", label: "Relecture" },
  { step: "fichier", label: "Fichier" },
];
const ORDER = STEPS.map(({ step }) => step);

function Segment({
  step,
  label,
  state,
  shown,
}: {
  step: Step;
  label: string;
  state: string;
  shown: MotionValue<number>;
}) {
  const fill = useTransform(shown, (value) => within(step, value));
  return (
    <li className="flex min-w-0 flex-1 flex-col gap-1.5" aria-current={state === "now" ? "step" : undefined}>
      <div className="h-1.5 overflow-hidden rounded-pill bg-fill">
        <motion.div
          className={`h-full origin-left rounded-pill ${step === "relecture" ? "bg-review" : "bg-action"} ${state === "now" ? "shimmer" : ""}`}
          style={{ scaleX: fill }}
        />
      </div>
      <span
        className={`flex items-center gap-1 truncate text-xs ${state === "todo" ? "text-ink-2" : "font-medium text-ink"}`}
      >
        {state === "done" && <Check size={13} strokeWidth={2.6} className="shrink-0 text-action" aria-hidden />}
        {label}
      </span>
    </li>
  );
}

/** The four steps as one continuous track; the step at work shimmers. */
export function StepTrack({ step, running, shown }: { step: Step; running: boolean; shown: MotionValue<number> }) {
  const at = ORDER.indexOf(step);
  return (
    <ol className="flex gap-1.5" aria-label="Étapes">
      {STEPS.map((item, index) => (
        <Segment
          key={item.step}
          {...item}
          shown={shown}
          state={index < at ? "done" : index === at && running ? "now" : "todo"}
        />
      ))}
    </ol>
  );
}
