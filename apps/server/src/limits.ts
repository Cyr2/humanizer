import type { Ask } from "./pipeline/llm.ts";

/**
 * Counts a visitor's documents over the last hour. In memory: a restart forgets, which is fine for a guard.
 * shortcut: one process only; several instances would each keep their own count.
 */
export function createRateLimit(perHour: number, now: () => number = Date.now) {
  const seen = new Map<string, number[]>();
  return (visitor: string): boolean => {
    const since = now() - 3_600_000;
    const recent = (seen.get(visitor) ?? []).filter((t) => t > since);
    if (recent.length >= perHour) {
      seen.set(visitor, recent);
      return false;
    }
    recent.push(now());
    seen.set(visitor, recent);
    // Visitors gone for an hour are forgotten, so the map never grows without end.
    if (seen.size > 10_000) for (const [key, times] of seen) if (times.every((t) => t <= since)) seen.delete(key);
    return true;
  };
}

/** At most `limit` model calls at once over the whole server; the others queue. */
export function limitAsk(ask: Ask, limit: number): Ask {
  let running = 0;
  const queue: (() => void)[] = [];
  return async (system, prompt, onText) => {
    if (running >= limit) await new Promise<void>((resolve) => queue.push(resolve));
    running += 1;
    try {
      return await ask(system, prompt, onText);
    } finally {
      running -= 1;
      queue.shift()?.();
    }
  };
}
