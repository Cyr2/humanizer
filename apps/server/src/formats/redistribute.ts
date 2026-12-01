import { diffWordsWithSpace } from "diff";

/**
 * Spreads a paragraph's new text over its old pieces (Word runs, HTML text nodes), so every kept word keeps the
 * formatting it had: bold stays on the bold word, a link on its text. Added words join the piece of the last kept
 * word before them, or of the next one at the start of the paragraph.
 */
export function redistribute(pieces: string[], next: string): string[] {
  if (pieces.length <= 1) return [next];
  const owner = pieces.flatMap((piece, i) => Array.from({ length: piece.length }, () => i));
  if (owner.length === 0) return [next, ...pieces.slice(1)];
  const out = pieces.map(() => "");
  let pos = 0;
  let last: number | undefined;
  // Words added before any kept word wait for it, so a removed first piece (a bold note) does not lend them its style.
  let waiting = "";
  for (const part of diffWordsWithSpace(pieces.join(""), next)) {
    if (part.removed) {
      pos += part.value.length;
      continue;
    }
    if (part.added) {
      if (last === undefined) waiting += part.value;
      else out[last] += part.value;
      continue;
    }
    for (const char of part.value) {
      last = owner[pos] ?? last ?? 0;
      out[last] += waiting + char;
      waiting = "";
      pos += char.length;
    }
  }
  if (waiting) out[owner[Math.min(pos, owner.length - 1)] ?? 0] += waiting;
  return out;
}
