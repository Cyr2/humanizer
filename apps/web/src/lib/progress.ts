import type { Step } from "@humanizer/protocol";

/** Where each step starts and how much of the bar it fills: the two passes are the long part. */
export const SPAN: Record<Step, [number, number]> = {
  lecture: [0, 0.05],
  reecriture: [0.05, 0.5],
  relecture: [0.55, 0.4],
  fichier: [0.95, 0.05],
};
export const overall = (step: Step, progress: number) => SPAN[step][0] + SPAN[step][1] * progress;
/** How far into its own step an overall value is, 0 to 1. */
export const within = (step: Step, value: number) => Math.min(1, Math.max(0, (value - SPAN[step][0]) / SPAN[step][1]));

/**
 * One frame of the shown value: it catches up with the server's figure fast, then creeps on slowly so the bar never
 * looks frozen between two events, without ever passing the end of the current step. It never goes back.
 */
export function ease(shown: number, target: number, step: Step, dt: number): number {
  if (shown < target - 0.0005) return shown + (target - shown) * (1 - Math.exp(-dt / 350));
  const [start, length] = SPAN[step];
  const cap = Math.min(start + length * 0.97, target + length * 0.2);
  return cap > shown ? shown + (cap - shown) * (1 - Math.exp(-dt / 9000)) : shown;
}
