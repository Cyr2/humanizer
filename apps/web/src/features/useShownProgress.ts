import { type MotionValue, useAnimationFrame, useMotionValue, useReducedMotion } from "motion/react";
import { useRef } from "react";
import type { Job } from "../lib/jobs.ts";
import { ease, within } from "../lib/progress.ts";

/**
 * The progress as drawn, eased each frame toward the server's figure (see `ease`). Motion values, not state: the
 * sheet, the counter and the track follow them without re-rendering React 60 times a second.
 */
export function useShownProgress(job: Job): { shown: MotionValue<number>; pass: MotionValue<number> } {
  const shown = useMotionValue(job.progress);
  const pass = useMotionValue(within(job.step, job.progress));
  const reduced = useReducedMotion();
  const latest = useRef(job);
  latest.current = job;
  useAnimationFrame((_, delta) => {
    const { progress, step, status } = latest.current;
    if (status === "waiting") return;
    // Reduced motion: the real figure, as it comes, with no glide and no creep.
    const next = reduced ? Math.max(shown.get(), progress) : ease(shown.get(), progress, step, delta);
    if (next !== shown.get()) shown.set(next);
    if (within(step, next) !== pass.get()) pass.set(within(step, next));
  });
  return { shown, pass };
}
