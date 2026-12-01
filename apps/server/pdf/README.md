# pdftool

Python side of the PDF pipeline. The Node server calls it as a subprocess, with no network access.

1. `to-docx` turns the uploaded PDF into a structured .docx. pdf2docx rebuilds the layout (runs, tables, bold, italic, highlight), then the tool repairs what pdf2docx leaves as page artefacts, using a second reading of the PDF with PyMuPDF:
   - headings (size relative to the body text, bold, « 1. » / « 2.1. » numbering) get Heading 1/2/3 and keep-with-next, and are split from a paragraph they are glued to;
   - running headers, footers and page numbers (lines repeated in the top/bottom 12 % of the pages) leave the body and come back as a real Word header/footer, with page numbers as PAGE / NUMPAGES fields;
   - footnotes (small text at the bottom of a page, starting with a number that is called in the body) become real Word footnotes (`word/footnotes.xml` + `w:footnoteReference`);
   - a table cut by a page break becomes one table, and a header row repeated on the continuation is dropped (it is marked as a repeating header row instead);
   - typed « • » / « 1. » paragraphs become List Bullet / List Number paragraphs, and each numbered list restarts at 1;
   - body layout is evened out: multi-line body paragraphs take the document's dominant alignment (never centered; a short line stays centered only if it was centered in the PDF), indent noise under 6 pt snaps to the dominant body indent, and list items get an explicit hanging indent (marker where it was in the PDF, text 0.63 cm further);
   - the per-page sections are removed, and paragraphs cut by a page or line break are joined again;
   - fonts are mapped to installed complete fonts (subset prefix stripped; Calibri → Carlito, Cambria → Caladea, Arial/Helvetica → Liberation Sans, Times → Liberation Serif, Courier → Liberation Mono, others → Liberation Serif/Sans by serif-ness). Word's private-use Symbol bullets become real « • ».
2. `check` verifies the PDF that LibreOffice exported from the corrected .docx before it goes back to the person.

## CLI contract

Each command prints exactly one JSON line on stdout (UTF-8). Logs and library chatter go to stderr (`PDFTOOL_DEBUG=1` for debug logs).

```
python3 pdftool.py to-docx <in.pdf> <out.docx>
```

- exit 0: `{"pages":3,"headings":6,"tables":1,"footnotes":2,"lists":2,"header":true,"footer":true,"warnings":[]}`
  - `headings`: heading paragraphs styled; `tables`: tables in the final docx; `footnotes`: Word footnotes created; `lists`: lists (groups of consecutive items), not items; `warnings`: French strings (heading or note not found, etc.).
- exit 2: `{"error":"<message en français pour la personne>"}` for a password-protected PDF, a PDF without extractable text (scan), or an unreadable file (including a pdf2docx crash).

```
python3 pdftool.py check <final.pdf> <source.docx>
```

- exit 0: `{"ok":true,"problems":[]}` or `{"ok":false,"problems":["…"]}` (French). Checks:
  - every word of the docx paragraphs, table cells and footnotes is in the PDF text (NFKC for ligatures, soft and line-end hyphens handled); at least 98 % of words overall, and no paragraph of 3+ words with less than half its words found;
  - no U+FFFD and no `.notdef` glyph (tofu); every font embedded (Type3 excepted);
  - no two text lines overlapping by more than 25 % of the smaller one;
  - at least as many tables (PyMuPDF `find_tables`) and footnotes as in the docx.
- exit 2: `{"error":"…"}` when either file cannot be read.
- exit 64: wrong arguments (usage on stderr, nothing on stdout).

## Install and test

```
python3 -m venv .venv && .venv/bin/pip install -r apps/server/pdf/requirements.txt
.venv/bin/python -m unittest apps/server/pdf/test_pdftool.py      # from the repo root
.venv/bin/python apps/server/pdf/make_fixture.py                   # regenerates test/fixtures/rapport.pdf (deterministic)
```

`requirements.txt` pins versions with manylinux x86_64 wheels for CPython 3.11 (Debian bookworm). PyMuPDF stays on 1.28.x: 2.x pulls onnxruntime.

## Known limits

The repairs are heuristics tuned on PDFs exported by word processors. They are covered by the fixture, not by a corpus of real uploads.

- Headings: a bold line at body size counts as a heading only when it is a single short line; bold first lines of paragraphs, or headings that are only coloured, are missed. Unnumbered heading levels come from font size only.
- Running headers/footers need at least 2 pages and must repeat on half of them; a first page with a different header keeps it in the body. A header that changes on each page (chapter titles) stays in the body.
- Footnotes are found only when the note starts with its number and the call is a smaller or superscript digit; symbol calls (*, †), endnotes, and notes continued on the next page are not handled. A note whose call is not found is removed from the body and reported in `warnings`.
- Paragraph joining needs the first part not to end a sentence and the second to start in lowercase (or the first to end with a comma or hyphen): a paragraph cut right before a proper noun stays split. A word hyphenated at a line end keeps its hyphen (« exem-ple »).
- Tables: only consecutive tables with the same column count are merged; borderless tables depend on pdf2docx's stream-table detection. Merged cells across the break are not reconciled.
- Lists: only one level; nested lists become flat. A numbered list needs at least two consecutive items.
- Multi-column layouts, text boxes, images with wrapped text and right-to-left scripts are left as pdf2docx produces them.
- `check` counts tables with PyMuPDF's table finder, which also reports false positives; it only flags too few. Footnote detection in the final PDF reuses the same heuristic as `to-docx`.
- Not tested here: LibreOffice's real export of the repaired docx (no LibreOffice on the development machine). The footnote, field and list markup follows the OOXML schema and reopens with python-docx.
