import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { loadDocument, loadPasted, UnreadableError } from "../src/formats/index.ts";
import { rtfToText } from "../src/formats/plain.ts";
import { redistribute } from "../src/formats/redistribute.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array) => new TextDecoder().decode(data);

/** Replaces each paragraph containing `from` by the same paragraph with `to`. */
const swap = (paragraphs: string[], from: string, to: string) => paragraphs.map((p) => p.replace(from, to));

describe("redistribute", () => {
  it("keeps every kept word in its own piece", () => {
    expect(
      redistribute(["Objectif : ", "les élèves d'associent la force."], "Objectif : les élèves associent la force."),
    ).toEqual(["Objectif : ", "les élèves associent la force."]);
  });

  it("gives added words to the piece of the word before them", () => {
    expect(redistribute(["Une ", "fente", " passe mal."], "Une fente est difficile.")).toEqual([
      "Une ",
      "fente",
      " est difficile.",
    ]);
  });

  it("empties a piece whose words all go, and gives words added at the start to the first kept piece", () => {
    expect(redistribute(["(préciser)", "Texte suivant."], "Ce texte suivant.")).toEqual(["", "Ce texte suivant."]);
  });

  it("puts everything in the one piece there is", () => {
    expect(redistribute(["abc"], "xyz")).toEqual(["xyz"]);
  });
});

describe("text and Markdown", () => {
  it("rebuilds the file around the changed paragraph only", async () => {
    const source = "# Titre\n\nUne phrase fautive.\r\n\r\nUne phrase juste.\n";
    const doc = await loadDocument("note.md", bytes(source));
    expect(doc.paragraphs).toEqual(["# Titre", "Une phrase fautive.", "Une phrase juste.\n"]);
    const [file] = await doc.render(swap(doc.paragraphs, "fautive", "corrigée"));
    expect(file?.name).toBe("note-relu.md");
    expect(text(file?.data ?? new Uint8Array())).toBe("# Titre\n\nUne phrase corrigée.\r\n\r\nUne phrase juste.\n");
  });

  it("leaves code blocks out, blank lines inside them included", async () => {
    const doc = await loadDocument("a.md", bytes("Avant.\n\n```js\nconst a = 1;\n\nconst b = 2;\n```\n\nAprès."));
    expect(doc.paragraphs).toEqual(["Avant.", "Après."]);
    const [file] = await doc.render(["Avant !", "Après !"]);
    expect(text(file?.data ?? new Uint8Array())).toBe("Avant !\n\n```js\nconst a = 1;\n\nconst b = 2;\n```\n\nAprès !");
  });

  it("drops a paragraph the correction emptied, with its blank line", async () => {
    const doc = await loadDocument("mail.txt", bytes("Bonjour,\n\nLe bilan.\n\nEt vous ?\n\nCordialement,"));
    const [file] = await doc.render(["Bonjour,", "Le bilan.", "", "Cordialement,"]);
    expect(text(file?.data ?? new Uint8Array())).toBe("Bonjour,\n\nLe bilan.\n\nCordialement,");
  });

  it("reads Windows-1252 text", async () => {
    const doc = await loadDocument("vieux.txt", new Uint8Array([0x45, 0x74, 0xe9, 0x2e]));
    expect(doc.paragraphs).toEqual(["Eté."]);
  });

  it("reads pasted text line by line and gives back exactly its lines and blank lines", async () => {
    const cv =
      "Jordan Smith\r\nProduct Designer\r\n\r\n\r\nEXPERIENCE\r\nAcme Led the redesign\n\n- Shipped 12 features\n";
    const doc = loadPasted(cv);
    expect(doc.paragraphs).toEqual([
      "Jordan Smith",
      "Product Designer",
      "",
      "",
      "EXPERIENCE",
      "Acme",
      "Led the redesign",
      "",
      "- Shipped 12 features",
      "",
    ]);
    const next = doc.paragraphs.map((p) => p.replace("Led", "Drove"));
    const [file] = await doc.render(next);
    expect(text(file?.data ?? new Uint8Array())).toBe(
      "Jordan Smith\nProduct Designer\n\n\nEXPERIENCE\nAcme\nDrove the redesign\n\n- Shipped 12 features\n",
    );
  });
});

describe("HTML", () => {
  it("keeps inline tags around their words and skips code", async () => {
    const source =
      "<html><head><title>T</title></head><body><p>Il <b>faut</b> d&eacute;cider vite.</p><pre>code &lt;</pre><p>Fin.</p></body></html>";
    const doc = await loadDocument("page.html", bytes(source));
    expect(doc.paragraphs).toEqual(["Il faut décider vite.", "Fin."]);
    const [file] = await doc.render(["Il faut décider tôt.", "Fin."]);
    expect(text(file?.data ?? new Uint8Array())).toBe(
      "<html><head><title>T</title></head><body><p>Il <b>faut</b> décider tôt.</p><pre>code &lt;</pre><p>Fin.</p></body></html>",
    );
  });
});

const WORD_DOC = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="w"><w:body>
<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Objectif :</w:t></w:r><w:r><w:t xml:space="preserve"> les élèves d'associent &amp; progressent.</w:t></w:r></w:p>
<w:p><w:r><w:t>Phrase juste.</w:t></w:r></w:p>
<w:p><mc:AlternateContent><mc:Choice><w:t>Boîte</w:t></mc:Choice><mc:Fallback><w:t>Boîte</w:t></mc:Fallback></mc:AlternateContent></w:p>
</w:body></w:document>`;

const zipOf = (files: Record<string, string>) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([path, content]) => [path, strToU8(content)])));

describe("Word", () => {
  it("rewrites only the changed run and keeps the bold one", async () => {
    const docx = zipOf({
      "[Content_Types].xml": "<Types/>",
      "word/document.xml": WORD_DOC,
      "word/styles.xml": "<styles/>",
    });
    const doc = await loadDocument("rapport.docx", docx);
    expect(doc.paragraphs).toEqual(["Objectif : les élèves d'associent & progressent.", "Phrase juste.", "Boîte"]);
    const [file] = await doc.render(swap(doc.paragraphs, "d'associent", "associent"));
    const files = unzipSync(file?.data ?? new Uint8Array());
    const xml = strFromU8(files["word/document.xml"] ?? new Uint8Array());
    expect(xml).toBe(WORD_DOC.replace("d'associent", "associent"));
    expect(strFromU8(files["word/styles.xml"] ?? new Uint8Array())).toBe("<styles/>");
    expect(file?.name).toBe("rapport-relu.docx");
  });

  it("marks a changed run's spaces as kept", async () => {
    const xml =
      "<w:document><w:body><w:p><w:r><w:t>Un</w:t></w:r><w:r><w:t>deux</w:t></w:r></w:p></w:body></w:document>";
    const doc = await loadDocument("a.docx", zipOf({ "word/document.xml": xml }));
    const [file] = await doc.render(["Un deux "]);
    const out = strFromU8(unzipSync(file?.data ?? new Uint8Array())["word/document.xml"] ?? new Uint8Array());
    expect(out).toContain('<w:t xml:space="preserve">Un deux </w:t>');
  });

  it("refuses a file that is not a zip", async () => {
    await expect(loadDocument("faux.docx", bytes("pas un zip"))).rejects.toBeInstanceOf(UnreadableError);
  });
});

describe("OpenDocument", () => {
  it("rewrites text in spans and keeps mimetype first", async () => {
    const content =
      '<office:document-content><office:body><office:text><text:h>Titre</text:h><text:p>Une <text:span text:style-name="T1">phrase</text:span> fautive.</text:p></office:text></office:body></office:document-content>';
    const odt = zipSync({
      mimetype: [strToU8("application/vnd.oasis.opendocument.text"), { level: 0 }],
      "content.xml": strToU8(content),
    });
    const doc = await loadDocument("note.odt", odt);
    expect(doc.paragraphs).toEqual(["Titre", "Une phrase fautive."]);
    const [file] = await doc.render(["Titre", "Une phrase corrigée."]);
    const files = unzipSync(file?.data ?? new Uint8Array());
    expect(Object.keys(files)[0]).toBe("mimetype");
    expect(strFromU8(files["content.xml"] ?? new Uint8Array())).toBe(content.replace("fautive", "corrigée"));
  });
});

describe("RTF", () => {
  it("reads paragraphs, accents and unicode, and skips tables of fonts", () => {
    const rtf =
      "{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}{\\*\\generator Word;}\\f0 \\'c9t\\'e9 chaud\\par C\\u339?ur\\~ici\\par}";
    expect(rtfToText(rtf)).toBe("Été chaud\nCœur ici\n");
  });

  it("turns an RTF into a Word file and a text file", async () => {
    const doc = await loadDocument("lettre.rtf", bytes("{\\rtf1 Bonjour.\\par Merci.}"));
    expect(doc.paragraphs).toEqual(["Bonjour.", "Merci."]);
    expect(doc.notice).toBeTruthy();
    const files = await doc.render(["Bonjour !", "Merci."]);
    expect(files.map((f) => f.name)).toEqual(["lettre-relu.docx", "lettre-relu.txt"]);
    expect(text(files[1]?.data ?? new Uint8Array())).toBe("Bonjour !\n\nMerci.");
  });

  it("refuses a file that only claims to be RTF", async () => {
    await expect(loadDocument("faux.rtf", bytes("bonjour"))).rejects.toBeInstanceOf(UnreadableError);
  });
});

describe("unknown formats", () => {
  it("names the old .doc and any other extension", async () => {
    await expect(loadDocument("vieux.doc", bytes(""))).rejects.toThrow(/\.docx/);
    await expect(loadDocument("image.png", bytes(""))).rejects.toThrow(/\.png/);
  });
});
