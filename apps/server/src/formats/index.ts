import { loadHtml } from "./html.ts";
import { loadOffice } from "./office.ts";
import { loadPdf } from "./pdf.ts";
import { loadRtf } from "./plain.ts";
import { loadText } from "./text.ts";
import { extensionOf, type Loaded, UnreadableError } from "./types.ts";

export type { Loaded, OutputFile } from "./types.ts";
export { UnreadableError } from "./types.ts";

/** Reads a document by its extension; throws UnreadableError with a message for the person. */
export async function loadDocument(name: string, data: Uint8Array): Promise<Loaded> {
  const extension = extensionOf(name);
  switch (extension) {
    case "txt":
    case "md":
    case "markdown":
      return loadText(name, data, extension);
    case "html":
    case "htm":
      return loadHtml(name, data);
    case "docx":
    case "odt":
      return loadOffice(name, data, extension);
    case "rtf":
      return loadRtf(name, data);
    case "pdf":
      return loadPdf(name, data);
    case "doc":
      throw new UnreadableError("Les anciens .doc ne sont pas lus : ouvre-le dans Word et enregistre-le en .docx.");
    default:
      throw new UnreadableError(
        `Les fichiers .${extension || "sans extension"} ne sont pas lus. Essaie Word, PDF ou texte.`,
      );
  }
}

/**
 * Pasted text, read line by line so its lines and blank lines come back as they went in; the result is also shown on
 * screen. A form sends its line breaks as \r\n; some apps paste Unicode line and paragraph separators.
 */
const LINE_BREAKS = new RegExp(`\r\n?|[${String.fromCharCode(0x2028, 0x2029)}]`, "g");
const NEWLINE = String.fromCharCode(10);

export const loadPasted = (text: string) =>
  loadText("texte.txt", new TextEncoder().encode(text.replace(LINE_BREAKS, NEWLINE)), "txt", true);
