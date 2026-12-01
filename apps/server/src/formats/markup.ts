import { redistribute } from "./redistribute.ts";

/** One run of text in the source, by its offsets, decoded. `open` is the tag it sits in, when that tag matters. */
export type Piece = { start: number; end: number; text: string; open?: { start: number; end: number } };

export type MarkupRules = {
  /** Tags that start or end a paragraph (`w:p`, `p`, `li`...). */
  boundary: (name: string) => boolean;
  /** Only text directly inside this tag counts (`w:t` in Word); any text when unset. */
  textTag?: string;
  /** Tags whose content is never read nor touched (scripts, code, deleted text). */
  skip: ReadonlySet<string>;
  decode: (raw: string) => string;
};

const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[!?][^>]*>|<[^>]*>|[^<]+/g;
const TAG_NAME = /^<\/?\s*([^\s/>]+)/;

type State = { paragraphs: Piece[][]; current: Piece[]; skipping?: { name: string; depth: number }; inText: boolean };

function flush(state: State) {
  if (state.current.length > 0) state.paragraphs.push(state.current);
  state.current = [];
}

/** Inside a skipped tag: only counts nested tags of the same name, to find where it ends. */
function skipTag(name: string, closing: boolean, selfClosing: boolean, skipping: { name: string; depth: number }) {
  if (name === skipping.name && !selfClosing) skipping.depth += closing ? -1 : 1;
  return skipping.depth === 0 ? undefined : skipping;
}

function onTag(token: string, start: number, rules: MarkupRules, state: State) {
  const name = TAG_NAME.exec(token)?.[1]?.toLowerCase();
  if (!name || token.startsWith("<!") || token.startsWith("<?")) return;
  const closing = token.startsWith("</");
  const selfClosing = token.endsWith("/>");
  if (state.skipping) {
    state.skipping = skipTag(name, closing, selfClosing, state.skipping);
    return;
  }
  if (rules.skip.has(name) && !closing && !selfClosing) {
    state.skipping = { name, depth: 1 };
    return;
  }
  if (rules.boundary(name)) flush(state);
  if (name === rules.textTag) {
    state.inText = !closing && !selfClosing;
    if (state.inText)
      state.current.push({
        start: start + token.length,
        end: start + token.length,
        text: "",
        open: { start, end: start + token.length },
      });
  }
}

/** The paragraphs of an XML or HTML source, each as the text pieces it is made of. */
export function scanMarkup(source: string, rules: MarkupRules): Piece[][] {
  const state: State = { paragraphs: [], current: [], inText: false };
  for (const match of source.matchAll(TOKEN)) {
    const token = match[0];
    const start = match.index;
    if (token.startsWith("<")) {
      onTag(token, start, rules, state);
      continue;
    }
    if (state.skipping) continue;
    const piece = { start, end: start + token.length, text: rules.decode(token) };
    const open = state.current.at(-1);
    // Word: the empty piece pushed by <w:t> takes its text, so the piece keeps its tag.
    if (rules.textTag) {
      if (state.inText && open?.open && open.text === "" && open.end === start) Object.assign(open, piece);
    } else state.current.push(piece);
  }
  flush(state);
  return state.paragraphs;
}

export type Replacement = { start: number; end: number; value: string };

/** Splices replacements into the source, last first so earlier offsets stay right. */
export function splice(source: string, replacements: Replacement[]): string {
  let out = source;
  for (const r of [...replacements].sort((a, b) => b.start - a.start))
    out = out.slice(0, r.start) + r.value + out.slice(r.end);
  return out;
}

/** The replacements that write `next[i]` into paragraph i, for the paragraphs whose text changed. */
export function rewrite(paragraphs: Piece[][], next: string[], encode: (text: string) => string): Replacement[] {
  return paragraphs.flatMap((pieces, i) => {
    const text = next[i];
    if (text === undefined || text === pieces.map((p) => p.text).join("")) return [];
    const spread = redistribute(
      pieces.map((p) => p.text),
      text,
    );
    return pieces.flatMap((piece, k): Replacement[] => {
      const value = spread[k] ?? "";
      return value === piece.text ? [] : [{ start: piece.start, end: piece.end, value: encode(value) }];
    });
  });
}

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Decodes XML entities; `named` adds HTML's. Unknown names stay as written. */
export function decodeEntities(raw: string, named: Record<string, string> = XML_ENTITIES): string {
  return raw.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) return String.fromCodePoint(Number.parseInt(body.slice(2), 16));
    if (body.startsWith("#")) return String.fromCodePoint(Number.parseInt(body.slice(1), 10));
    return named[body] ?? whole;
  });
}

export const encodeText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
