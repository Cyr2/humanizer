import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { loadOffice } from "./office.ts";
import { baseName, correctedName, type Loaded, type OutputFile, UnreadableError } from "./types.ts";

/** Said before every PDF download, word for word as the owner wrote it. */
export const PDF_NOTICE =
  "Je te rends un PDF corrigé. Sa mise en page peut différer légèrement de l'original (sauts de page, polices, espacements). Si tu as le fichier d'origine (Word…), envoie-le plutôt : la mise en page sera alors conservée à l'identique.";

/** Said when the exported PDF fails its check: the corrected Word file goes alone. */
export const PDF_FALLBACK_NOTICE =
  "Le PDF corrigé n'a pas passé le contrôle de mise en page : je te rends le Word corrigé à la place, à ouvrir et exporter en PDF toi-même. Si tu as le fichier d'origine (Word…), envoie-le plutôt : la mise en page sera alors conservée à l'identique.";

/** Runs a program and gives back its standard output; rejects on a non-zero exit, with the exit code. */
export type Run = (program: string, args: string[], timeoutMs: number) => Promise<{ code: number; stdout: string }>;

const runProcess: Run = (program, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(program, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (stderr) console.warn(`${program} : ${stderr.slice(0, 2000)}`);
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      resolve({ code, stdout });
    });
  });

const PDFTOOL = fileURLToPath(new URL("../../pdf/pdftool.py", import.meta.url));
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const convertedSchema = z.object({ error: z.string().optional() }).loose();
const checkSchema = z.object({ ok: z.boolean(), problems: z.array(z.string()).default([]) });

/** The last JSON line a tool printed: logs may come before it. */
const lastJson = (stdout: string): unknown => JSON.parse(stdout.trim().split("\n").at(-1) ?? "null");

/** One conversion at a time per slot: LibreOffice and pdf2docx each take a CPU and hundreds of MB. */
function slots(limit: number) {
  let running = 0;
  const queue: (() => void)[] = [];
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (running >= limit) await new Promise<void>((resolve) => queue.push(resolve));
    running += 1;
    try {
      return await work();
    } finally {
      running -= 1;
      queue.shift()?.();
    }
  };
}

export type PdfTools = { python: string; soffice: string; run: Run };

/**
 * A PDF goes through Word: pdf2docx rebuilds its structure (headings, tables, footnotes, lists, headers and footers,
 * see pdf/pdftool.py), the .docx is corrected like any other, then LibreOffice exports it back to PDF with complete
 * fonts. The original PDF is never written into: its lines would not reflow and its embedded fonts lack glyphs.
 * The exported PDF is checked before it is given; if it fails, the corrected .docx goes alone and the screen says so.
 */
export function createPdfLoader(tools: PdfTools) {
  const inSlot = slots(2);
  const work = async <T>(fn: (dir: string) => Promise<T>): Promise<T> => {
    const dir = await mkdtemp(join(tmpdir(), "humanizer-pdf-"));
    try {
      return await fn(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  const toDocx = (data: Uint8Array) =>
    inSlot(() =>
      work(async (dir) => {
        const [input, output] = [join(dir, "in.pdf"), join(dir, "out.docx")];
        await writeFile(input, data);
        const { code, stdout } = await tools.run(tools.python, [PDFTOOL, "to-docx", input, output], 180_000);
        const result = convertedSchema.safeParse(safeJson(stdout));
        if (code !== 0 || !result.success)
          throw new UnreadableError(
            result.success && result.data.error
              ? result.data.error
              : "Ce PDF n'a pas pu être lu. Essaie avec le fichier d'origine (Word…).",
          );
        return new Uint8Array(await readFile(output));
      }),
    );

  /** The corrected .docx as a PDF, if LibreOffice exports it and the export passes its check. */
  const toCheckedPdf = (docx: Uint8Array) =>
    inSlot(() =>
      work(async (dir) => {
        const source = join(dir, "corrige.docx");
        await writeFile(source, docx);
        // Its own profile per run: two LibreOffice runs sharing one profile block each other.
        const profile = `-env:UserInstallation=file://${join(dir, `lo-${randomUUID()}`).replaceAll("\\", "/")}`;
        const exported = await tools.run(
          tools.soffice,
          [profile, "--headless", "--convert-to", "pdf", "--outdir", dir, source],
          180_000,
        );
        if (exported.code !== 0) return undefined;
        const pdfPath = join(dir, "corrige.pdf");
        const checked = await tools.run(tools.python, [PDFTOOL, "check", pdfPath, source], 120_000);
        const verdict = checkSchema.safeParse(safeJson(checked.stdout));
        if (!verdict.success || !verdict.data.ok) {
          console.warn(`PDF exporté refusé : ${verdict.success ? verdict.data.problems.join(" ; ") : checked.stdout}`);
          return undefined;
        }
        return new Uint8Array(await readFile(pdfPath));
      }),
    );

  return async function loadPdf(name: string, data: Uint8Array): Promise<Loaded> {
    const office = loadOffice(`${baseName(name)}.docx`, await toDocx(data), "docx");
    const loaded: Loaded = {
      paragraphs: office.paragraphs,
      notice: PDF_NOTICE,
      render: async (next) => {
        const [docx] = await office.render(next);
        if (!docx) return [];
        const pdf = await toCheckedPdf(docx.data).catch((error: unknown) => {
          console.warn("Export PDF en échec", error);
          return undefined;
        });
        const word: OutputFile = { ...docx, mime: DOCX_MIME };
        if (pdf) return [{ name: correctedName(name, "pdf"), mime: "application/pdf", data: pdf }, word];
        // The notice is read after render (process.ts): the person learns why only a Word file comes back.
        loaded.notice = PDF_FALLBACK_NOTICE;
        return [word];
      },
    };
    return loaded;
  };
}

function safeJson(stdout: string): unknown {
  try {
    return lastJson(stdout);
  } catch {
    return undefined;
  }
}

/** The tools as the Docker image installs them; PDF_PYTHON and SOFFICE override for a local run. */
export const loadPdf = createPdfLoader({
  python: process.env.PDF_PYTHON || "python3",
  soffice: process.env.SOFFICE || "soffice",
  run: runProcess,
});
