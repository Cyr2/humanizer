import type { Mode } from "@humanizer/protocol";
import { z } from "zod";
import { withoutEmDashes } from "./dashes.ts";
import type { Language } from "./language.ts";
import { type Ask, BusyError } from "./llm.ts";
import { firstPassPrompt, reviewPrompt } from "./prompts.ts";

/** About 4 000 tokens of text per call: long enough for context, short enough for a reply that does not wander. */
const CHUNK_CHARS = 12_000;

const replySchema = z.object({
  edits: z.array(z.object({ id: z.number().int(), text: z.string(), reason: z.string().default("") })),
  notes: z.array(z.string()).default([]),
  /** Every paragraph the model read and leaves as it is, by id. */
  unchanged: z.array(z.number().int()).default([]),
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

const lineBreaks = (text: string) => (text.match(/\n/g) ?? []).length;

/**
 * Checked without AI: every id sent comes back, in "edits" or in "unchanged". A missing one means a paragraph was
 * skipped, whatever the model says; an empty or cut reply fails here too.
 */
export function missingIds(reply: Reply, sent: Set<number>): number[] {
  const back = new Set([...reply.edits.map((e) => e.id), ...reply.unchanged]);
  return [...sent].filter((id) => !back.has(id));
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

/** A reply read and checked: valid JSON, and every id sent is in it. */
function checkedReply(raw: string, sent: Set<number>): Reply {
  const parsed = parseReply(raw);
  const missing = missingIds(parsed, sent);
  if (missing.length > 0) throw new Error(`Paragraphes absents de la réponse : ${missing.join(", ")}`);
  return { ...parsed, edits: parsed.edits.filter((e) => sent.has(e.id)) };
}

/**
 * One call, its reply read. A failed call, a reply that is not the expected JSON, or one that leaves out a paragraph
 * is asked again once; a second failure throws, and the whole document fails rather than coming back half done.
 */
async function editsFor(ask: Ask, system: string, payload: unknown, sent: Set<number>, watch?: Watch): Promise<Reply> {
  const prompt = JSON.stringify(payload);
  const live = watch && watchReply(watch);
  try {
    return checkedReply(await ask(system, prompt, live?.push), sent);
  } catch (error) {
    if (error instanceof BusyError) throw error;
    console.warn(`Réponse refusée, nouvel essai (${error instanceof Error ? error.message : error})`);
    live?.reset();
    const reminder = `Réponds uniquement avec l'objet JSON {"edits":[...],"notes":[...],"unchanged":[...]} : chaque id reçu doit être dans "edits" ou dans "unchanged".`;
    return checkedReply(await ask(system, `${prompt}\n\n${reminder}`, live?.push), sent);
  }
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

/**
 * A part of the document was not treated (a call failed twice, a reply was empty or invalid). The whole document
 * fails: "Rien à corriger" must only ever mean that every part was read and confirmed clean.
 */
export class UnavailableError extends Error {
  constructor() {
    super("Le traitement a échoué, réessaie.");
  }
}

/** What happened, without the text: one log line per document. */
export type Stats = { chunks: number; proposed: number; changed: number };
/** `notes`: the author's notes to themself, kept in the text and listed in the summary. */
export type Correction = { text: string[]; reasons: Map<number, string>; notes: string[]; stats: Stats };
/** A pass and how far it is, from 0 to 1. */
export type Progress = (step: Pass, fraction: number) => void;
/** A change spotted while the model writes it: shown live, the final list comes at the end. */
export type Found = (step: Pass, id: number, reason: string) => void;

/**
 * The two passes of the stage report's review, automated: a rewrite, then a reviewer who compares each original to
 * its rewrite and fixes any shift in meaning. Any chunk that fails either pass fails the document: nothing unchecked
 * reaches the person, and nothing untreated passes for clean.
 */
export async function correct(input: {
  paragraphs: string[];
  mode: Mode;
  language: Language;
  ask: Ask;
  onProgress?: Progress;
  onFound?: Found;
  parallel?: number;
}): Promise<Correction> {
  const { paragraphs, mode, language, ask, onProgress, onFound, parallel = 3 } = input;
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
  /** Runs one chunk's call; a failure is logged and fails the whole document once the pass ends. */
  let failed = 0;
  const attempt = async (pass: Pass, work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      if (error instanceof BusyError) throw error;
      failed += 1;
      console.warn(`${pass} : un morceau a échoué deux fois (${error instanceof Error ? error.message : error})`);
    }
  };
  const rewriting = passProgress("reecriture", chunks, onProgress);
  await mapLimited(chunks, parallel, async (chunk) => {
    const index = chunks.indexOf(chunk);
    await attempt("reecriture", async () => {
      const reply = await editsFor(
        ask,
        firstPassPrompt(mode, language),
        chunk.map((id) => ({ id, text: paragraphs[id] })),
        new Set(chunk),
        watchFor("reecriture", rewriting, index),
      );
      remember(reply.notes);
      for (const edit of reply.edits) if (edit.text !== paragraphs[edit.id]) proposals.set(edit.id, edit);
    });
    rewriting.done(index);
  });

  if (failed > 0) throw new UnavailableError();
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
    // The text comes back with exactly the line breaks and blank lines it went in with.
    if (lineBreaks(fixed) !== lineBreaks(original)) {
      console.warn(`Paragraphe ${id} gardé d'origine : la réécriture changeait les retours à la ligne`);
      return;
    }
    text[id] = fixed;
    // A paragraph where only em dashes changed is not a change to report.
    if (withoutEmDashes(fixed) !== withoutEmDashes(original)) reasons.set(id, final.reason);
  };
  const reviewing = passProgress("relecture", chunks, onProgress);
  await mapLimited(chunks, parallel, async (chunk) => {
    const index = chunks.indexOf(chunk);
    const payload = chunk.map((id) => ({ id, original: paragraphs[id], proposition: proposals.get(id)?.text }));
    await attempt("relecture", async () => {
      const watch = watchFor("relecture", reviewing, index);
      const reply = await editsFor(ask, reviewPrompt(mode, language), payload, new Set(chunk), watch);
      remember(reply.notes);
      const reviewed = new Map(reply.edits.map((e) => [e.id, e]));
      for (const id of chunk) settle(id, reviewed.get(id) ?? proposals.get(id));
    });
    reviewing.done(index);
  });
  if (failed > 0) throw new UnavailableError();
  return {
    // The em dash check runs on every paragraph, touched or not; on its own it is not a change worth listing.
    text: text.map(withoutEmDashes),
    reasons,
    notes: [...notes],
    stats: { chunks: chunks.length, proposed: proposals.size, changed: reasons.size },
  };
}
