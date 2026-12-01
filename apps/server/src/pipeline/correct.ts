import type { Mode } from "@humanizer/protocol";
import { z } from "zod";
import { type Ask, BusyError } from "./llm.ts";
import { firstPassPrompt, reviewPrompt } from "./prompts.ts";

/** About 4 000 tokens of text per call: long enough for context, short enough for a reply that does not wander. */
const CHUNK_CHARS = 12_000;

const editsSchema = z.object({
  edits: z.array(z.object({ id: z.number().int(), text: z.string(), reason: z.string().default("") })),
});
type Edit = z.infer<typeof editsSchema>["edits"][number];

/** The reply's JSON object, even wrapped in a code block or a sentence. */
export function parseEdits(reply: string): Edit[] {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("Réponse sans JSON");
  return editsSchema.parse(JSON.parse(reply.slice(start, end + 1))).edits;
}

/** Groups paragraph ids into calls of at most CHUNK_CHARS (one longer paragraph goes alone). */
export function chunksOf(paragraphs: string[], ids: number[]): number[][] {
  const chunks: number[][] = [];
  let current: number[] = [];
  let size = 0;
  for (const id of ids) {
    const length = paragraphs[id]?.length ?? 0;
    if (current.length > 0 && size + length > CHUNK_CHARS) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(id);
    size += length;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** At most `limit` calls at once for this document; the others wait their turn. */
async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** One call, its reply read; a reply that is not the expected JSON is asked again once. */
async function editsFor(ask: Ask, system: string, payload: unknown, allowed: Set<number>): Promise<Edit[]> {
  const prompt = JSON.stringify(payload);
  let reply = await ask(system, prompt);
  let edits: Edit[];
  try {
    edits = parseEdits(reply);
  } catch {
    reply = await ask(system, `${prompt}\n\nRéponds uniquement avec l'objet JSON {"edits":[...]}.`);
    edits = parseEdits(reply);
  }
  return edits.filter((e) => allowed.has(e.id));
}

/**
 * Models write the straight apostrophe; a paragraph typed with the curly one (’, as Word puts it in French) keeps it.
 * A paragraph with more straight ones than curly ones is left as the model wrote it.
 */
export function keepApostrophes(original: string, rewrite: string): string {
  const curly = original.split("’").length - 1;
  const straight = original.split("'").length - 1;
  return curly > 0 && curly >= straight ? rewrite.replace(/(\p{L})'(?=\p{L})/gu, "$1’") : rewrite;
}

/** Every call failed: better an error than a document handed back untouched as if it were fine. */
export class UnavailableError extends Error {
  constructor() {
    super("Le correcteur ne répond pas pour l'instant. Réessaie dans un moment.");
  }
}

export type Correction = { text: string[]; reasons: Map<number, string> };
export type Progress = (step: "reecriture" | "relecture", done: number, total: number) => void;

/**
 * The two passes of the stage report's review, automated: a rewrite, then a reviewer who compares each original to
 * its rewrite and fixes any shift in meaning. A chunk whose review fails keeps its original text: nothing unchecked
 * reaches the person.
 */
export async function correct(input: {
  paragraphs: string[];
  mode: Mode;
  ask: Ask;
  onProgress?: Progress;
  parallel?: number;
}): Promise<Correction> {
  const { paragraphs, mode, ask, onProgress, parallel = 3 } = input;
  const ids = paragraphs.flatMap((p, i) => (/\p{L}/u.test(p) ? [i] : []));
  const chunks = chunksOf(paragraphs, ids);
  const proposals = new Map<number, Edit>();
  let done = 0;
  let failed = 0;
  await mapLimited(chunks, parallel, async (chunk) => {
    try {
      const edits = await editsFor(
        ask,
        firstPassPrompt(mode),
        chunk.map((id) => ({ id, text: paragraphs[id] })),
        new Set(chunk),
      );
      for (const edit of edits) if (edit.text !== paragraphs[edit.id]) proposals.set(edit.id, edit);
    } catch (error) {
      if (error instanceof BusyError) throw error;
      failed += 1;
      console.warn(
        `Réécriture d'un morceau en échec, il reste tel quel (${error instanceof Error ? error.message : error})`,
      );
    }
    onProgress?.("reecriture", ++done, chunks.length);
  });

  if (chunks.length > 0 && failed === chunks.length) throw new UnavailableError();
  const text = [...paragraphs];
  const reasons = new Map<number, string>();
  /** The reviewer's last word on a paragraph, written in the document's own apostrophes. */
  const settle = (id: number, final: Edit | undefined) => {
    const original = paragraphs[id] ?? "";
    const fixed = final ? keepApostrophes(original, final.text) : original;
    if (!final || fixed === original) return;
    text[id] = fixed;
    reasons.set(id, final.reason);
  };
  done = 0;
  failed = 0;
  await mapLimited(chunks, parallel, async (chunk) => {
    const payload = chunk.map((id) => ({ id, original: paragraphs[id], proposition: proposals.get(id)?.text }));
    try {
      const reviewed = new Map(
        (await editsFor(ask, reviewPrompt(mode), payload, new Set(chunk))).map((e) => [e.id, e]),
      );
      for (const id of chunk) settle(id, reviewed.get(id) ?? proposals.get(id));
    } catch (error) {
      if (error instanceof BusyError) throw error;
      failed += 1;
      console.warn(
        `Relecture d'un morceau en échec, il reste d'origine (${error instanceof Error ? error.message : error})`,
      );
    }
    onProgress?.("relecture", ++done, chunks.length);
  });
  if (chunks.length > 0 && failed === chunks.length) throw new UnavailableError();
  return { text, reasons };
}
