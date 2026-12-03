import { correctedName, decodeBytes, type Loaded } from "./types.ts";

const MIME: Record<string, string> = { md: "text/markdown", markdown: "text/markdown" };

/** Splits on blank lines, keeping the separators so the file is rebuilt byte for byte around the changes. */
function blocksOf(source: string): { text: string; frozen: boolean }[] {
  const parts = source.split(/(\r?\n(?:[ \t]*\r?\n)+)/);
  const blocks: { text: string; frozen: boolean }[] = [];
  let fence: { text: string } | undefined;
  for (const [i, part] of parts.entries()) {
    const separator = i % 2 === 1;
    if (fence) {
      fence.text += part;
      if (!separator && fenceCount(part) % 2 === 1) fence = undefined;
      continue;
    }
    if (separator) {
      blocks.push({ text: part, frozen: true });
      continue;
    }
    // A Markdown code block is copied untouched, blank lines inside it included.
    const code = /^ {4}|^\t/.test(part) && part.split("\n").every((l) => /^( {4}|\t)/.test(l) || l.trim() === "");
    const block = { text: part, frozen: code || fenceCount(part) > 0 };
    blocks.push(block);
    if (fenceCount(part) % 2 === 1) fence = block;
  }
  return blocks;
}

const fenceCount = (text: string) => text.match(/^\s*(```|~~~)/gm)?.length ?? 0;

/**
 * One block per line, the line breaks kept as frozen separators: pasted text (a CV, a mail) comes back with exactly
 * its lines and blank lines, whatever the model does. Lines inside a ``` fence stay untouched.
 */
function linesOf(source: string): { text: string; frozen: boolean }[] {
  let inFence = false;
  return source.split(/(\n)/).map((part, i) => {
    if (i % 2 === 1) return { text: part, frozen: true };
    const fence = /^\s*(```|~~~)/.test(part);
    const frozen = inFence || fence;
    if (fence) inFence = !inFence;
    return { text: part, frozen };
  });
}

export function loadText(name: string, data: Uint8Array, extension: string, byLine = false): Loaded {
  const source = decodeBytes(data);
  const blocks = byLine ? linesOf(source) : blocksOf(source);
  const editable = blocks.filter((b) => !b.frozen);
  return {
    paragraphs: editable.map((b) => b.text),
    render: async (next) => {
      const replaced = new Map(editable.map((b, i) => [b, next[i] ?? b.text]));
      // A paragraph the correction removed (a question to the reader) takes its blank-line separator with it.
      const kept = blocks.filter((b, i) => {
        const gone = (block: (typeof blocks)[number] | undefined) =>
          block !== undefined && replaced.has(block) && replaced.get(block)?.trim() === "" && block.text.trim() !== "";
        return !gone(b) && !(b.frozen && gone(blocks[i - 1]) && i > 1);
      });
      const text = kept.map((b) => replaced.get(b) ?? b.text).join("");
      return [
        {
          name: correctedName(name),
          mime: `${MIME[extension] ?? "text/plain"}; charset=utf-8`,
          data: new TextEncoder().encode(text),
        },
      ];
    },
  };
}
