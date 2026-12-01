import { decodeEntities, encodeText, rewrite, scanMarkup, splice } from "./markup.ts";
import { correctedName, decodeBytes, type Loaded } from "./types.ts";

const BLOCKS = new Set(
  "address article aside blockquote body br caption dd details div dl dt figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p section summary table tbody td tfoot th thead tr ul".split(
    " ",
  ),
);
const SKIP = new Set(["head", "script", "style", "pre", "code", "textarea", "noscript", "svg", "math"]);

/** The named entities French and English text uses; any other stays as written. */
const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: String.fromCharCode(160),
  laquo: "«",
  raquo: "»",
  rsquo: "’",
  lsquo: "‘",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
  ndash: "–",
  mdash: "—",
  oelig: "œ",
  OElig: "Œ",
  ...Object.fromEntries(
    [..."aeiou"].flatMap((v) => [
      [`${v}acute`, `${v}́`.normalize()],
      [`${v}grave`, `${v}̀`.normalize()],
      [`${v}circ`, `${v}̂`.normalize()],
      [`${v}uml`, `${v}̈`.normalize()],
      [`${v.toUpperCase()}acute`, `${v.toUpperCase()}́`.normalize()],
      [`${v.toUpperCase()}grave`, `${v.toUpperCase()}̀`.normalize()],
      [`${v.toUpperCase()}circ`, `${v.toUpperCase()}̂`.normalize()],
    ]),
  ),
  ccedil: "ç",
  Ccedil: "Ç",
};

/**
 * A paragraph is the text between two block tags, its inline tags (<b>, <a>...) kept around their words.
 * shortcut: the corrected file is always written as UTF-8; a page declaring another charset needs its meta changed.
 */
export function loadHtml(name: string, data: Uint8Array): Loaded {
  const source = decodeBytes(data);
  const paragraphs = scanMarkup(source, {
    boundary: (tag) => BLOCKS.has(tag),
    skip: SKIP,
    decode: (raw) => decodeEntities(raw, NAMED),
  });
  return {
    paragraphs: paragraphs.map((pieces) => pieces.map((p) => p.text).join("")),
    render: async (next) => [
      {
        name: correctedName(name),
        mime: "text/html; charset=utf-8",
        data: new TextEncoder().encode(splice(source, rewrite(paragraphs, next, encodeText))),
      },
    ],
  };
}
