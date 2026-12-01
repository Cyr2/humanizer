import { z } from "zod";

/** `humaniser`: fautes et tics d'IA. `fautes`: orthographe, grammaire et coquilles seulement. */
export const modeSchema = z.enum(["humaniser", "fautes"]);
export type Mode = z.infer<typeof modeSchema>;

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILES = 10;
/** About 150 pages: past this the wait and the cost stop making sense for one document. */
export const MAX_CHARS = 400_000;

/** Every extension the server reads; the web's file picker accepts the same list. */
export const ACCEPTED_EXTENSIONS = ["txt", "md", "markdown", "html", "htm", "docx", "odt", "rtf", "pdf"] as const;

/** One piece of a change as shown: kept, removed or added text. */
export const diffPartSchema = z.object({ kind: z.enum(["same", "removed", "added"]), text: z.string() });
export type DiffPart = z.infer<typeof diffPartSchema>;

export const changeSchema = z.object({ parts: z.array(diffPartSchema), reason: z.string() });
export type Change = z.infer<typeof changeSchema>;

export const outputFileSchema = z.object({ name: z.string(), mime: z.string(), base64: z.string() });
export type OutputFile = z.infer<typeof outputFileSchema>;

export const stepSchema = z.enum(["lecture", "reecriture", "relecture", "fichier"]);
export type Step = z.infer<typeof stepSchema>;

/** One line of the NDJSON stream POST /api/process answers with. */
export const processEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("step"), step: stepSchema, progress: z.number().min(0).max(1) }),
  /** The document is read: how many paragraphs it has, so the screen can draw them. */
  z.object({ type: z.literal("start"), paragraphs: z.number().int() }),
  /** A change spotted while the model writes it, by paragraph index: shown live, the `done` list is the final one. */
  z.object({
    type: z.literal("found"),
    step: z.enum(["reecriture", "relecture"]),
    id: z.number().int(),
    reason: z.string(),
  }),
  z.object({
    type: z.literal("done"),
    paragraphs: z.number().int(),
    changes: z.array(changeSchema),
    files: z.array(outputFileSchema),
    /** The whole corrected text, for pasted text: shown with a copy button. */
    text: z.string().optional(),
    /** The author's notes to themself, kept in the text and listed for the person. Absent in older history entries. */
    notes: z.array(z.string()).optional(),
    /** Set when the layout could not be kept (PDF, RTF): the screen says so. */
    notice: z.string().optional(),
  }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);
export type ProcessEvent = z.infer<typeof processEventSchema>;
