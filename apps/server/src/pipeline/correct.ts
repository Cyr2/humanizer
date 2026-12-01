import type { Mode } from "@humanizer/protocol";
import { z } from "zod";
import { type Ask, BusyError } from "./llm.ts";
import { firstPassPrompt, reviewPrompt } from "./prompts.ts";

/** About 4 000 tokens of text per call: long enough for context, short enough for a reply that does not wander. */
const CHUNK_CHARS = 12_000;

const replySchema = z.object({
  edits: z.array(z.object({ id: z.number().int(), text: z.string(), reason: z.string().default("") })),
  notes: z.array(z.string()).default([]),
});
type Reply = z.infer<typeof replySchema>;
type Edit = Reply["edits"][number];

/** The reply's JSON object, even wrapped in a code block or a sentence. */
export function parseReply(reply: string): Reply {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("Réponse sans JSON");
  return replySchema.parse(JSON.parse(reply.slice(start, end + 1)));
}

/** Notes an author leaves to themself, in brackets or parentheses: « (préciser le rythme) », « [à compléter] », « TODO ». */
const NOTE =
  /[([][^()[\]]*?(?:préciser|compléter|vérifier|todo|à faire|ajouter|insérer|citer|sourcer|reformuler)[^()[\]]*[)\]]|\bTODO\b[^.\n]*/giu;
export const notesIn = (text: string) => [...text.matchAll(NOTE)].map((m) => m[0]);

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

/** What a reply shows while it is being written: the paragraph the model is on, and each finished edit's reason. */
export type Watch = { onId: (id: number) => void; onEdit: (id: number, reason: string) => void };

const ID = /"id"\s*:\s*(\d+)/g;
// An edit is finished once its reason's closing quote is written. Keys come in the order FORMAT asks for.
const FINISHED = /"id"\s*:\s*(\d+)(?:(?!"id"\s*:)[\s\S])*?"reason"\s*:\s*"((?:[^"\\]|\\.)*)"/g;

/** Reads a reply as it streams in. shortcut: rescans the whole reply on each piece; fine for replies of ~15 000 chars. */
export function watchReply(watch: Watch) {
  let buffer = "";
  let lastId: number | undefined;
  // The SDK may stream the same reply again (an internal retry, measured in production): one hint per paragraph.
  const told = new Set<number>();
  return {
    reset: () => {
      buffer = "";
    },
    push: (delta: string) => {
      buffer += delta;
      const id = [...buffer.matchAll(ID)].at(-1)?.[1];
      // Ids come in document order; a replayed reply starting over never moves the progress back.
      if (id !== undefined && Number(id) > (lastId ?? -1)) {
        lastId = Number(id);
        watch.onId(lastId);
      }
      for (const [, editId, reason] of buffer.matchAll(FINISHED)) {
        if (told.has(Number(editId))) continue;
        told.add(Number(editId));
        try {
          watch.onEdit(Number(editId), JSON.parse(`"${reason}"`));
        } catch {
          // A reason with a broken escape is only a live hint: the final JSON decides.
        }
      }
    },
  };
}

/** One call, its reply read; a reply that is not the expected JSON is asked again once. */
async function editsFor(
  ask: Ask,
  system: string,
  payload: unknown,
  allowed: Set<number>,
  watch?: Watch,
): Promise<Reply> {
  const prompt = JSON.stringify(payload);
  const live = watch && watchReply(watch);
  let reply = await ask(system, prompt, live?.push);
  let parsed: Reply;
  try {
    parsed = parseReply(reply);
  } catch {
    live?.reset();
    reply = await ask(
      system,
      `${prompt}\n\nRéponds uniquement avec l'objet JSON {"edits":[...],"notes":[...]}.`,
      live?.push,
    );
    parsed = parseReply(reply);
  }
  return { edits: parsed.edits.filter((e) => allowed.has(e.id)), notes: parsed.notes };
}

type Pass = "reecriture" | "relecture";

/**
 * How far a pass is, from its chunks: a finished chunk counts whole, a running one by the place in it of the paragraph
 * the model is writing about. Reports only when the whole percent changes.
 */
function passProgress(pass: Pass, chunks: number[][], report?: Progress) {
  const partial = chunks.map(() => 0);
  let last = -1;
  const send = () => {
    const percent = Math.floor((partial.reduce((a, b) => a + b, 0) / Math.max(chunks.length, 1)) * 100);
    if (percent === last) return;
    last = percent;
    report?.(pass, percent / 100);
  };
  return {
    at: (chunk: number, id: number) => {
      const place = chunks[chunk]?.indexOf(id) ?? -1;
      if (place < 0) return;
      partial[chunk] = Math.max(partial[chunk] ?? 0, place / (chunks[chunk]?.length ?? 1));
      send();
    },
    done: (chunk: number) => {
      partial[chunk] = 1;
      send();
    },
  };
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

/** `notes`: the author's notes to themself, kept in the text and listed in the summary. */
export type Correction = { text: string[]; reasons: Map<number, string>; notes: string[] };
/** A pass and how far it is, from 0 to 1. */
export type Progress = (step: Pass, fraction: number) => void;
/** A change spotted while the model writes it: shown live, the final list comes at the end. */
export type Found = (step: Pass, id: number, reason: string) => void;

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
  onFound?: Found;
  parallel?: number;
}): Promise<Correction> {
  const { paragraphs, mode, ask, onProgress, onFound, parallel = 3 } = input;
  const ids = paragraphs.flatMap((p, i) => (/\p{L}/u.test(p) ? [i] : []));
  const chunks = chunksOf(paragraphs, ids);
  const proposals = new Map<number, Edit>();
  // The notes a pattern finds, then those the model names; a name that is not in the document is not kept.
  const whole = paragraphs.join("\n");
  const notes = new Set(paragraphs.flatMap(notesIn));
  const remember = (named: string[]) => {
    for (const note of named) if (note.trim() && whole.includes(note.trim())) notes.add(note.trim());
  };
  const watchFor = (pass: Pass, progress: ReturnType<typeof passProgress>, chunk: number): Watch => ({
    onId: (id) => progress.at(chunk, id),
    onEdit: (id, reason) => onFound?.(pass, id, reason),
  });
  let failed = 0;
  const rewriting = passProgress("reecriture", chunks, onProgress);
  await mapLimited(chunks, parallel, async (chunk) => {
    const index = chunks.indexOf(chunk);
    try {
      const reply = await editsFor(
        ask,
        firstPassPrompt(mode),
        chunk.map((id) => ({ id, text: paragraphs[id] })),
        new Set(chunk),
        watchFor("reecriture", rewriting, index),
      );
      remember(reply.notes);
      for (const edit of reply.edits) if (edit.text !== paragraphs[edit.id]) proposals.set(edit.id, edit);
    } catch (error) {
      if (error instanceof BusyError) throw error;
      failed += 1;
      console.warn(
        `Réécriture d'un morceau en échec, il reste tel quel (${error instanceof Error ? error.message : error})`,
      );
    }
    rewriting.done(index);
  });

  if (chunks.length > 0 && failed === chunks.length) throw new UnavailableError();
  const text = [...paragraphs];
  const reasons = new Map<number, string>();
  /**
   * The reviewer's last word on a paragraph, written in the document's own apostrophes. A version that lost one of the
   * paragraph's author notes is not applied: the note matters more than the style.
   */
  const settle = (id: number, final: Edit | undefined) => {
    const original = paragraphs[id] ?? "";
    const fixed = final ? keepApostrophes(original, final.text) : original;
    if (!final || fixed === original) return;
    if (notesIn(original).some((note) => !fixed.includes(note))) {
      console.warn(`Paragraphe ${id} gardé d'origine : la réécriture perdait une note de l'auteur`);
      return;
    }
    text[id] = fixed;
    reasons.set(id, final.reason);
  };
  failed = 0;
  const reviewing = passProgress("relecture", chunks, onProgress);
  await mapLimited(chunks, parallel, async (chunk) => {
    const index = chunks.indexOf(chunk);
    const payload = chunk.map((id) => ({ id, original: paragraphs[id], proposition: proposals.get(id)?.text }));
    try {
      const watch = watchFor("relecture", reviewing, index);
      const reply = await editsFor(ask, reviewPrompt(mode), payload, new Set(chunk), watch);
      remember(reply.notes);
      const reviewed = new Map(reply.edits.map((e) => [e.id, e]));
      for (const id of chunk) settle(id, reviewed.get(id) ?? proposals.get(id));
    } catch (error) {
      if (error instanceof BusyError) throw error;
      failed += 1;
      console.warn(
        `Relecture d'un morceau en échec, il reste d'origine (${error instanceof Error ? error.message : error})`,
      );
    }
    reviewing.done(index);
  });
  if (chunks.length > 0 && failed === chunks.length) throw new UnavailableError();
  return { text, reasons, notes: [...notes] };
}
