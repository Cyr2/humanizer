import { Document, Packer, Paragraph } from "docx";
import { extractText, getDocumentProxy } from "unpdf";
import { correctedName, decodeBytes, type Loaded, UnreadableError } from "./types.ts";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** For formats whose layout cannot be written back: the corrected text as a Word file and a text file. */
function asNewFiles(name: string, paragraphs: string[], notice: string): Loaded {
  return {
    paragraphs,
    notice,
    render: async (next) => {
      const doc = new Document({ sections: [{ children: next.map((text) => new Paragraph({ text })) }] });
      return [
        { name: correctedName(name, "docx"), mime: DOCX_MIME, data: new Uint8Array(await Packer.toArrayBuffer(doc)) },
        {
          name: correctedName(name, "txt"),
          mime: "text/plain; charset=utf-8",
          data: new TextEncoder().encode(next.join("\n\n")),
        },
      ];
    },
  };
}

/** A PDF's lines, joined back into paragraphs: a line that does not end a sentence goes on with the next one. */
export function paragraphsOfPdfPage(page: string): string[] {
  const out: string[] = [];
  let current = "";
  for (const raw of page.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      if (current) out.push(current);
      current = "";
      continue;
    }
    // A word cut at the end of the line ("inter-" then "national") is mended.
    current = current.endsWith("-") ? current.slice(0, -1) + line : current ? `${current} ${line}` : line;
    if (/[.!?:»"]$/.test(line)) {
      out.push(current);
      current = "";
    }
  }
  if (current) out.push(current);
  return out;
}

export async function loadPdf(name: string, data: Uint8Array): Promise<Loaded> {
  let pages: string[];
  try {
    const pdf = await getDocumentProxy(data);
    pages = (await extractText(pdf, { mergePages: false })).text;
  } catch {
    throw new UnreadableError("Ce PDF ne s'ouvre pas : il est peut-être abîmé ou protégé par un mot de passe.");
  }
  const paragraphs = pages.flatMap(paragraphsOfPdfPage);
  if (!paragraphs.some((p) => /\p{L}/u.test(p)))
    throw new UnreadableError("Ce PDF ne contient pas de texte lisible (c'est sans doute un scan).");
  return asNewFiles(name, paragraphs, "La mise en page d'un PDF ne se réécrit pas : tu récupères un Word et un texte.");
}

const RTF_SKIP =
  /^(fonttbl|colortbl|stylesheet|info|pict|header|footer|headerl|headerr|footerl|footerr|object|themedata|datastore|latentstyles|listtable|listoverridetable|rsidtbl|generator|xmlnstbl)$/;
const RTF_TOKEN = /\\([a-z]+)(-?\d+)? ?|\\'([0-9a-f]{2})|\\([{}\\~_*-])|([{}])|\r?\n|([^\\{}\r\n]+)/gi;

type RtfState = { out: string; skip: number[]; depth: number; uc: number; drop: number };

function rtfWord(word: string, arg: string | undefined, s: RtfState) {
  if (RTF_SKIP.test(word)) s.skip.push(s.depth);
  else if (word === "par" || word === "line") s.out += "\n";
  else if (word === "tab") s.out += "\t";
  else if (word === "uc") s.uc = Number(arg ?? 1);
  else if (word === "u" && arg !== undefined) {
    s.out += String.fromCharCode(Number(arg) < 0 ? Number(arg) + 65536 : Number(arg));
    s.drop = s.uc;
  }
}

function rtfBrace(brace: string, s: RtfState) {
  if (brace === "{") s.depth += 1;
  else {
    if (s.skip.at(-1) === s.depth) s.skip.pop();
    s.depth -= 1;
  }
}

/** Non-breaking space, optional hyphen and non-breaking hyphen; `{`, `}` and `\` stand for themselves. */
const ESCAPED: Record<string, string> = { "~": String.fromCharCode(160), _: "-", "-": "" };
const CP1252 = new TextDecoder("windows-1252");

/** Plain characters: a byte in hex, an escaped sign or text, minus the fallback characters that follow a \u. */
function rtfChars(hex: string | undefined, escaped: string | undefined, text: string | undefined, s: RtfState) {
  let chars = hex
    ? CP1252.decode(new Uint8Array([Number.parseInt(hex, 16)]))
    : escaped
      ? (ESCAPED[escaped] ?? escaped)
      : (text ?? "");
  if (s.drop > 0 && (hex || text)) {
    const dropped = hex ? 1 : Math.min(s.drop, chars.length);
    chars = hex ? "" : chars.slice(dropped);
    s.drop -= dropped;
  }
  s.out += chars;
}

/** The text of an RTF file: control words read for breaks and accents, every other group or word dropped. */
export function rtfToText(source: string): string {
  const s: RtfState = { out: "", skip: [], depth: 0, uc: 1, drop: 0 };
  for (const [, word, arg, hex, escaped, brace, text] of source.matchAll(RTF_TOKEN)) {
    if (brace) rtfBrace(brace, s);
    if (brace || s.skip.length > 0) continue;
    // {\* ...} holds data a reader that does not know it must ignore: the whole group.
    if (escaped === "*") s.skip.push(s.depth);
    else if (word) rtfWord(word.toLowerCase(), arg, s);
    else rtfChars(hex, escaped, text, s);
  }
  return s.out;
}

export function loadRtf(name: string, data: Uint8Array): Loaded {
  const source = decodeBytes(data);
  if (!source.startsWith("{\\rtf")) throw new UnreadableError("Ce fichier n'est pas un vrai RTF.");
  const paragraphs = rtfToText(source)
    .split("\n")
    .map((p) => p.trim())
    .filter(Boolean);
  return asNewFiles(name, paragraphs, "La mise en forme d'un RTF n'est pas gardée : tu récupères un Word et un texte.");
}
