export type OutputFile = { name: string; mime: string; data: Uint8Array };

/**
 * A document read for correction: its paragraphs as plain text, and how to write it back.
 * `render` takes one text per paragraph, in order, and only rewrites those that changed.
 */
export type Loaded = {
  paragraphs: string[];
  render: (next: string[]) => Promise<OutputFile[]>;
  /** Said on screen when the original layout cannot be kept. */
  notice?: string;
};

/** A file the server cannot read as the format its name says. Its message is shown as is. */
export class UnreadableError extends Error {}

export const baseName = (name: string) => name.replace(/\.[^.]+$/, "");
export const extensionOf = (name: string) => /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";
/** The corrected copy never takes the original's name: downloading it must not overwrite the original. */
export const correctedName = (name: string, extension = extensionOf(name)) => `${baseName(name)}-relu.${extension}`;

/** UTF-8 when it is valid, else Windows-1252 (old Notepad and Word exports). */
export function decodeBytes(data: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data).replace(/^﻿/, "");
  } catch {
    return new TextDecoder("windows-1252").decode(data);
  }
}
