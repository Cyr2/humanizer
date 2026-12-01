import { type Change, MAX_CHARS, type Mode, type ProcessEvent } from "@humanizer/protocol";
import { diffWordsWithSpace } from "diff";
import type { Loaded } from "./formats/index.ts";
import { correct } from "./pipeline/correct.ts";
import type { Ask } from "./pipeline/llm.ts";

export class TooLongError extends Error {
  constructor(chars: number) {
    super(
      `Ce document fait environ ${Math.round(chars / 2700)} pages : la limite est de 150. Coupe-le en plusieurs fichiers.`,
    );
  }
}

/** The change as shown: words kept, removed and added. */
export function changeOf(before: string, after: string, reason: string): Change {
  const parts = diffWordsWithSpace(before, after).map((p) => ({
    kind: p.added ? ("added" as const) : p.removed ? ("removed" as const) : ("same" as const),
    text: p.value,
  }));
  return { parts, reason };
}

/** Reads, corrects and writes one document, telling each step as it starts. */
export async function* processDocument(input: {
  load: () => Promise<Loaded>;
  mode: Mode;
  ask: Ask;
  pasted?: boolean;
}): AsyncGenerator<ProcessEvent> {
  yield { type: "step", step: "lecture", progress: 0 };
  const doc = await input.load();
  const chars = doc.paragraphs.reduce((sum, p) => sum + p.length, 0);
  if (chars > MAX_CHARS) throw new TooLongError(chars);

  // The passes report through a queue the generator drains, since a generator cannot yield from a callback.
  const events: ProcessEvent[] = [{ type: "step", step: "reecriture", progress: 0 }];
  let wake = () => {};
  let finished = false;
  const correction = correct({
    paragraphs: doc.paragraphs,
    mode: input.mode,
    ask: input.ask,
    onProgress: (step, done, total) => {
      events.push({ type: "step", step, progress: done / total });
      wake();
    },
  }).finally(() => {
    finished = true;
    wake();
  });
  // Handled below by the await; this only keeps Node from calling the rejection unhandled meanwhile.
  correction.catch(() => {});
  for (;;) {
    for (let event = events.shift(); event; event = events.shift()) yield event;
    if (finished) break;
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
  }
  const { text, reasons } = await correction;

  yield { type: "step", step: "fichier", progress: 0 };
  const files = await doc.render(text);
  const changes = [...reasons.entries()]
    .sort(([a], [b]) => a - b)
    .map(([i, reason]) => changeOf(doc.paragraphs[i] ?? "", text[i] ?? "", reason));
  yield {
    type: "done",
    paragraphs: doc.paragraphs.filter((p) => /\p{L}/u.test(p)).length,
    changes,
    files: files.map((f) => ({ name: f.name, mime: f.mime, base64: Buffer.from(f.data).toString("base64") })),
    ...(input.pasted ? { text: new TextDecoder().decode(files[0]?.data) } : {}),
    ...(doc.notice ? { notice: doc.notice } : {}),
  };
}
