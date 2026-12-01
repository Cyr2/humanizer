/**
 * Runs the whole PDF path inside the Docker image, without the model: the fixture PDF is rebuilt as Word, a typo is
 * fixed, LibreOffice exports it and the export is checked. CI runs it on every image (.github/workflows/ci.yml).
 */
import { readFile } from "node:fs/promises";
import { loadDocument } from "../src/formats/index.ts";

const fixture = new URL("../test/fixtures/rapport.pdf", import.meta.url);
const started = Date.now();
const doc = await loadDocument("rapport.pdf", new Uint8Array(await readFile(fixture)));
console.info(`${doc.paragraphs.length} paragraphes lus en ${Date.now() - started} ms`);
const fixed = doc.paragraphs.map((p) => p.replace("d'associent", "d'associer").replace("d’associent", "d’associer"));
if (fixed.every((p, i) => p === doc.paragraphs[i])) throw new Error("La faute du fixture n'a pas été trouvée");
const files = await doc.render(fixed);
console.info(files.map((f) => `${f.name} (${f.data.length} octets)`).join(", "));
if (!files.some((f) => f.name.endsWith(".pdf"))) {
  console.error(`Pas de PDF rendu : ${doc.notice}`);
  process.exit(1);
}
console.info(`Chaîne PDF complète en ${Date.now() - started} ms`);
