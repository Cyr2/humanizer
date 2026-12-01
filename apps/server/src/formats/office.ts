import { strFromU8, strToU8, type Unzipped, unzipSync, type ZipOptions, zipSync } from "fflate";
import { decodeEntities, encodeText, type MarkupRules, type Piece, rewrite, scanMarkup, splice } from "./markup.ts";
import { correctedName, type Loaded, UnreadableError } from "./types.ts";

/** Past this once unzipped, the file is a zip bomb or far beyond what a person writes. */
const MAX_UNZIPPED = 300 * 1024 * 1024;

type OfficeFormat = {
  mime: string;
  /** The parts that hold text the reader sees. */
  parts: (path: string) => boolean;
  rules: MarkupRules;
  /** Extra edits a changed piece needs in its own tag (Word drops edge spaces without xml:space). */
  fixTag?: (piece: Piece, source: string) => { start: number; end: number; value: string } | undefined;
};

const WORD: OfficeFormat = {
  mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  parts: (p) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(p),
  rules: {
    boundary: (name) => name === "w:p",
    textTag: "w:t",
    // The fallback copy of a text box repeats its text for old readers: Word reads the first copy.
    skip: new Set(["mc:fallback"]),
    decode: decodeEntities,
  },
  fixTag: (piece, source) => {
    if (!piece.open) return undefined;
    const tag = source.slice(piece.open.start, piece.open.end);
    if (tag.includes("xml:space")) return undefined;
    return { ...piece.open, value: tag.replace(/^<w:t/, '<w:t xml:space="preserve"') };
  },
};

const OPEN_DOCUMENT: OfficeFormat = {
  mime: "application/vnd.oasis.opendocument.text",
  parts: (p) => p === "content.xml" || p === "styles.xml",
  rules: {
    boundary: (name) => name === "text:p" || name === "text:h",
    // Comments and the text of notes' citations are not the author's prose.
    skip: new Set(["office:annotation", "text:note-citation", "office:font-face-decls", "office:automatic-styles"]),
    decode: decodeEntities,
  },
};

function unzip(data: Uint8Array): Unzipped {
  let total = 0;
  try {
    return unzipSync(data, {
      filter: (file) => {
        total += file.originalSize;
        if (total > MAX_UNZIPPED) throw new UnreadableError("Ce document est trop gros une fois décompressé.");
        return true;
      },
    });
  } catch (error) {
    if (error instanceof UnreadableError) throw error;
    throw new UnreadableError("Ce fichier est abîmé ou n'est pas vraiment un document Word ou OpenDocument.");
  }
}

export function loadOffice(name: string, data: Uint8Array, extension: "docx" | "odt"): Loaded {
  const format = extension === "docx" ? WORD : OPEN_DOCUMENT;
  const files = unzip(data);
  const parts = Object.keys(files)
    .filter(format.parts)
    .map((path) => {
      const source = strFromU8(files[path] ?? new Uint8Array());
      return { path, source, paragraphs: scanMarkup(source, format.rules) };
    });
  if (parts.length === 0)
    throw new UnreadableError("Ce fichier n'a pas le contenu d'un document Word ou OpenDocument.");
  const all = parts.flatMap((part) => part.paragraphs.map((pieces) => ({ part, pieces })));
  return {
    paragraphs: all.map(({ pieces }) => pieces.map((p) => p.text).join("")),
    render: async (next) => {
      const out: Unzipped = { ...files };
      let offset = 0;
      for (const part of parts) {
        const mine = next.slice(offset, offset + part.paragraphs.length);
        offset += part.paragraphs.length;
        const replacements = rewrite(part.paragraphs, mine, encodeText);
        if (replacements.length === 0) continue;
        const touched = new Set(replacements.map((r) => r.start));
        const tags = part.paragraphs
          .flat()
          .filter((piece) => touched.has(piece.start))
          .flatMap((piece) => format.fixTag?.(piece, part.source) ?? []);
        out[part.path] = strToU8(splice(part.source, [...replacements, ...tags]));
      }
      return [{ name: correctedName(name), mime: format.mime, data: zip(out) }];
    },
  };
}

/** OpenDocument wants its `mimetype` first and stored as is; everything else is compressed. */
function zip(files: Unzipped): Uint8Array {
  const entries: Record<string, Uint8Array | [Uint8Array, ZipOptions]> = {};
  if (files.mimetype) entries.mimetype = [files.mimetype, { level: 0 }];
  for (const [path, data] of Object.entries(files)) if (path !== "mimetype") entries[path] = data;
  return zipSync(entries, { level: 6 });
}
