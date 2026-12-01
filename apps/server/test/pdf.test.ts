import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { createPdfLoader, PDF_FALLBACK_NOTICE, PDF_NOTICE, type Run } from "../src/formats/pdf.ts";
import { UnreadableError } from "../src/formats/types.ts";

const DOC = "<w:document><w:body><w:p><w:r><w:t>Les élèves d'associent.</w:t></w:r></w:p></w:body></w:document>";

/** Stands in for pdftool.py and LibreOffice: writes the files they would write, answers what they would answer. */
type Options = { convert?: "ok" | "scan"; exportOk?: boolean; checkOk?: boolean };

async function toDocx(args: string[], options: Options) {
  if (options.convert === "scan") return { code: 2, stdout: '{"error":"Ce PDF est un scan."}' };
  await writeFile(args[3] ?? "", zipSync({ "word/document.xml": strToU8(DOC) }));
  return { code: 0, stdout: 'log\n{"pages":1,"headings":0,"tables":0,"footnotes":0,"lists":0,"warnings":[]}' };
}

async function exportPdf(args: string[], options: Options) {
  if (options.exportOk === false) return { code: 1, stdout: "" };
  await writeFile(join(args[args.indexOf("--outdir") + 1] ?? "", "corrige.pdf"), "%PDF-1.7 corrigé");
  return { code: 0, stdout: "" };
}

/** check: the exported PDF and the .docx it came from must both be there. */
async function check(args: string[], options: Options) {
  await readFile(args[2] ?? "");
  const ok = options.checkOk !== false;
  return { code: 0, stdout: JSON.stringify({ ok, problems: ok ? [] : ["texte manquant : associent"] }) };
}

function fakeTools(options: Options) {
  const calls: string[] = [];
  const run: Run = async (program, args) => {
    calls.push(`${program} ${args.find((a) => a === "to-docx" || a === "check" || a === "--convert-to") ?? ""}`);
    if (args.includes("to-docx")) return toDocx(args, options);
    if (args.includes("--convert-to")) return exportPdf(args, options);
    return check(args, options);
  };
  return { run, calls };
}

const pdfBytes = new TextEncoder().encode("%PDF-1.4");

describe("PDF through Word", () => {
  it("corrects the rebuilt .docx and gives a checked PDF plus the .docx, with the notice", async () => {
    const { run, calls } = fakeTools({});
    const load = createPdfLoader({ python: "py", soffice: "lo", run });
    const doc = await load("Rapport.pdf", pdfBytes);
    expect(doc.paragraphs).toEqual(["Les élèves d'associent."]);
    expect(doc.notice).toBe(PDF_NOTICE);
    const files = await doc.render(["Les élèves associent."]);
    expect(files.map((f) => [f.name, f.mime])).toEqual([
      ["Rapport-relu.pdf", "application/pdf"],
      ["Rapport-relu.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ]);
    expect(strFromU8(unzipSync(files[1]?.data ?? new Uint8Array())["word/document.xml"] ?? new Uint8Array())).toContain(
      "Les élèves associent.",
    );
    expect(calls).toEqual(["py to-docx", "lo --convert-to", "py check"]);
  });

  it("gives the .docx alone and says why when the exported PDF fails its check", async () => {
    const load = createPdfLoader({ python: "py", soffice: "lo", run: fakeTools({ checkOk: false }).run });
    const doc = await load("Rapport.pdf", pdfBytes);
    const files = await doc.render(doc.paragraphs);
    expect(files.map((f) => f.name)).toEqual(["Rapport-relu.docx"]);
    expect(doc.notice).toBe(PDF_FALLBACK_NOTICE);
  });

  it("gives the .docx alone when LibreOffice fails", async () => {
    const load = createPdfLoader({ python: "py", soffice: "lo", run: fakeTools({ exportOk: false }).run });
    const doc = await load("Rapport.pdf", pdfBytes);
    expect((await doc.render(doc.paragraphs)).map((f) => f.name)).toEqual(["Rapport-relu.docx"]);
  });

  it("passes on the converter's message for an unreadable PDF", async () => {
    const load = createPdfLoader({ python: "py", soffice: "lo", run: fakeTools({ convert: "scan" }).run });
    await expect(load("Scan.pdf", pdfBytes)).rejects.toEqual(new UnreadableError("Ce PDF est un scan."));
  });
});
