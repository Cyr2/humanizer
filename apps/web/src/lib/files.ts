import { ACCEPTED_EXTENSIONS, MAX_FILE_BYTES, MAX_FILES, type OutputFile } from "@humanizer/protocol";

export const ACCEPT = ACCEPTED_EXTENSIONS.map((e) => `.${e}`).join(",");

export type Kind = "word" | "pdf" | "open" | "text";
export const kindOf = (name: string): Kind => {
  const ext = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";
  if (ext === "docx" || ext === "rtf") return "word";
  if (ext === "pdf") return "pdf";
  if (ext === "odt") return "open";
  return "text";
};
export const extensionLabel = (name: string) => (/\.([^.]+)$/.exec(name)?.[1] ?? "txt").slice(0, 4).toUpperCase();

/** The files that can go, and a sentence for those that cannot. */
export function screen(files: File[]): { ok: File[]; refused?: string } {
  const accepted = new Set<string>(ACCEPTED_EXTENSIONS);
  const ext = (f: File) => /\.([^.]+)$/.exec(f.name)?.[1]?.toLowerCase() ?? "";
  const tooBig = files.filter((f) => f.size > MAX_FILE_BYTES);
  const unknown = files.filter((f) => !accepted.has(ext(f)));
  const ok = files.filter((f) => f.size <= MAX_FILE_BYTES && accepted.has(ext(f))).slice(0, MAX_FILES);
  const refused = [
    tooBig.length > 0 ? `${tooBig.map((f) => f.name).join(", ")} dépasse 25 Mo` : "",
    unknown.length > 0 ? `${unknown.map((f) => f.name).join(", ")} n'est pas un format lu (Word, PDF, texte)` : "",
    files.length - tooBig.length - unknown.length > MAX_FILES ? `${MAX_FILES} fichiers au plus à la fois` : "",
  ].filter(Boolean);
  return refused.length > 0 ? { ok, refused: `${refused.join(" ; ")}.` } : { ok };
}

export function download(file: OutputFile) {
  const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: file.mime }));
  const link = Object.assign(document.createElement("a"), { href: url, download: file.name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
