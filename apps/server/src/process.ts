import { type Change, MAX_CHARS, type Mode, type ProcessEvent } from "@humanizer/protocol";
import { diffWordsWithSpace } from "diff";
import type { Loaded } from "./formats/index.ts";
import { correct } from "./pipeline/correct.ts";
import { detectLanguage, UnsupportedLanguageError } from "./pipeline/language.ts";
import type { Ask } from "./pipeline/llm.ts";

export class TooLongError extends Error {
  constructor(chars: number) {
    super(
      `Ce document fait environ ${Math.round(chars / 2700)} pages : la limite est de 150. Coupe-le en plusieurs fichiers.`,
    );
  }
}

/** Kept text shown around a change; the rest of a long paragraph folds into "…". */
const CONTEXT = 60;

/** Cuts kept text to its edges, at a space: the start of the paragraph, its end, or both around a fold. */
function fold(text: string, keepStart: boolean, keepEnd: boolean): string {
  if (text.length <= CONTEXT * 2 + 10) return text;
  const head = keepStart ? `${text.slice(0, CONTEXT).replace(/\s\S*$/, "")} ` : "";
  const tail = keepEnd ? ` ${text.slice(-CONTEXT).replace(/^\S*\s/, "")}` : "";
  return `${head}…${tail}`;
}

/**
 * The change as shown: kept text, then each change as one removed block and one added block. A word-by-word diff
 * interleaves them (« des et Techniques et des ») and reads as noise.
 */
export function changeOf(before: string, after: string, reason: string): Change {
  const raw = diffWordsWithSpace(before, after);
  const merged: Change["parts"] = [];
  let removed = "";
  let added = "";
  const flush = () => {
    if (removed) merged.push({ kind: "removed", text: removed });
    if (added) merged.push({ kind: "added", text: added });
    removed = "";
    added = "";
  };
  raw.forEach((part, i) => {
    const next = raw[i + 1];
    if (part.removed) removed += part.value;
    else if (part.added) added += part.value;
    // A space or a single word between two changes belongs to both blocks, so the change reads as one phrase.
    else if ((removed || added) && /^\s*\S{0,15}\s*$/.test(part.value) && (next?.added || next?.removed)) {
      removed += part.value;
      added += part.value;
    } else {
      flush();
      merged.push({ kind: "same", text: part.value });
    }
  });
  flush();
  const parts = merged.map((part, i) =>
    part.kind === "same" ? { ...part, text: fold(part.text, i > 0, i < merged.length - 1) } : part,
  );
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
  const language = detectLanguage(doc.paragraphs.join("\n"));
  if (!language) throw new UnsupportedLanguageError();
  const started = Date.now();

  // The passes report through a queue the generator drains, since a generator cannot yield from a callback.
  const events: ProcessEvent[] = [
    { type: "start", paragraphs: doc.paragraphs.length },
    { type: "step", step: "reecriture", progress: 0 },
  ];
  let wake = () => {};
  let finished = false;
  const push = (event: ProcessEvent) => {
    events.push(event);
    wake();
  };
  const correction = correct({
    paragraphs: doc.paragraphs,
    mode: input.mode,
    language,
    ask: input.ask,
    onProgress: (step, progress) => push({ type: "step", step, progress }),
    onFound: (step, id, reason) => push({ type: "found", step, id, reason }),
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
  const { text, reasons, notes, stats } = await correction;
  // One line per document, never its text: enough to tell a real "nothing to fix" from a failure afterwards.
  console.info(
    JSON.stringify({
      traitement: "fini",
      mode: input.mode,
      langue: language,
      paragraphes: doc.paragraphs.length,
      caracteres: chars,
      ...stats,
      notes: notes.length,
      ms: Date.now() - started,
    }),
  );

  yield { type: "step", step: "fichier", progress: 0 };
  const files = await doc.render(text);
  const changes = [...reasons.entries()]
    .sort(([a], [b]) => a - b)
    .map(([i, reason]) => changeOf(doc.paragraphs[i] ?? "", text[i] ?? "", reason));
  yield {
    type: "done",
    paragraphs: doc.paragraphs.filter((p) => /\p{L}/u.test(p)).length,
    changes,
    notes,
    files: files.map((f) => ({ name: f.name, mime: f.mime, base64: Buffer.from(f.data).toString("base64") })),
    ...(input.pasted ? { text: new TextDecoder().decode(files[0]?.data) } : {}),
    ...(doc.notice ? { notice: doc.notice } : {}),
  };
}
