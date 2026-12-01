#!/usr/bin/env python3
"""PDF side of Humanizer: turn an uploaded PDF into a clean, structured .docx, and check the final PDF.

    python3 pdftool.py to-docx <in.pdf> <out.docx>
    python3 pdftool.py check <final.pdf> <source.docx>

Each command prints ONE JSON line on stdout; logs go to stderr. See README.md for the contract.

Why two tools: pdf2docx rebuilds the layout (runs, tables, fonts, highlight) but keeps the PDF's page
artefacts as body text: one section per page, running header and page numbers, footnotes typed at the
bottom of each page, tables cut in two, typed bullets, one paragraph per line. PyMuPDF reads the PDF
again to know what those artefacts are, and the repair step turns them back into real Word structure
so the LLM only sees prose and LibreOffice can reflow the document.
"""

from __future__ import annotations

import contextlib
import copy
import json
import logging
import math
import re
import statistics
import sys
import tempfile
import unicodedata
from collections import Counter, defaultdict
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from pathlib import Path

import pymupdf
from docx import Document
from docx.document import Document as DocxDocument
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.opc.constants import CONTENT_TYPE as CT
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.opc.packuri import PackURI
from docx.opc.part import XmlPart
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Pt

log = logging.getLogger("pdftool")
pymupdf.set_messages(stream=sys.stderr)  # PyMuPDF and pdf2docx warnings must not reach stdout

# Messages for the person who uploaded the file (French, say what to do).
ERR_UNREADABLE = "Ce PDF est illisible ou abîmé. Exportez-le de nouveau depuis le logiciel d'origine, puis déposez-le."
ERR_PASSWORD = "Ce PDF est protégé par un mot de passe. Retirez la protection, puis déposez-le de nouveau."
ERR_SCAN = (
    "Ce PDF ne contient pas de texte sélectionnable (c'est sans doute un scan). "
    "Déposez le document d'origine (Word, ODT) ou un PDF exporté depuis un traitement de texte."
)
ERR_DOCX = "Le document Word de référence est illisible."

MIN_TEXT_CHARS = 40  # below this, the PDF is a scan or empty
BAND = 0.12  # share of page height at top and bottom where running headers/footers live
HEADING_RATIO = 1.15  # a line this much bigger than the body text is a heading
FOOTNOTE_RATIO = 0.92  # footnote text is smaller than the body text
WORDS_FOUND_MIN = 0.98
BULLET_RE = re.compile(r"^\s*[•●▪■◦‣∙·○□➢►–—\-*]\s*")
NUMBERED_ITEM_RE = re.compile(r"^\s*(\d{1,3}|[a-zA-Z])[.)]\s+")
HEADING_NUMBER_RE = re.compile(r"^(\d{1,2}(?:\.\d{1,2})*)\.?\s+\S")
PAGE_NUMBER_RE = re.compile(r"^[-–—\s]*(page\s*)?#(\s*(/|sur|of|de)\s*#)?[-–—\s]*$", re.IGNORECASE)
SENTENCE_END = tuple(".!?…:;»\"”)")
W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


class UserError(Exception):
    """A problem the uploader can fix; the message is shown to them as is."""


# ---------------------------------------------------------------- text helpers


def norm(text: str) -> str:
    """NFKC (ligatures, non-breaking spaces) and collapsed whitespace, so PDF and docx texts compare."""
    return " ".join(unicodedata.normalize("NFKC", text).replace("\xad", "").split())


def mask_digits(text: str) -> str:
    """« Page 3 / 4 » and « Page 1 / 4 » are the same running footer."""
    return re.sub(r"\d+", "#", norm(text))


def squash(text: str) -> str:
    """Compare texts whose spaces were lost or added by line joins."""
    return re.sub(r"\s", "", norm(text))


def words(text: str) -> list[str]:
    """Words for the presence check: letters and digits only, case folded."""
    return re.findall(r"[^\W_]+", norm(text).casefold())


# ---------------------------------------------------------------- PDF analysis


@dataclass
class Line:
    """One text line of the PDF, with what the heuristics need."""

    page: int
    block: int
    bbox: pymupdf.Rect
    text: str
    size: float
    bold: bool
    spans: list[dict]


@dataclass
class Footnote:
    number: int
    page: int
    text: str


@dataclass
class Analysis:
    """What PyMuPDF tells us about the PDF, used to repair pdf2docx's output."""

    pages: int
    page_size: tuple[float, float]
    body_size: float
    running: set[str] = field(default_factory=set)  # masked texts of headers/footers/page numbers
    header: list[Line] = field(default_factory=list)
    footer: list[Line] = field(default_factory=list)
    headings: list[tuple[str, int]] = field(default_factory=list)
    footnotes: list[Footnote] = field(default_factory=list)
    calls: list[int] = field(default_factory=list)  # footnote call numbers in reading order
    line_joins: set[tuple[str, str]] = field(default_factory=set)
    serif_fonts: dict[str, bool] = field(default_factory=dict)
    body_top: float = 0.0
    body_bottom: float = 0.0
    line_chars: int = 80  # characters in a full body line: longer paragraphs span several lines
    centered: set[str] = field(default_factory=set)  # body lines really centered on the page


def open_pdf(path: str) -> pymupdf.Document:
    """Open the PDF or raise the user-facing reason it cannot be used."""
    try:
        doc = pymupdf.open(path, filetype="pdf")
    except Exception as error:  # PyMuPDF raises several types for broken files
        log.debug("open failed: %r", error)
        raise UserError(ERR_UNREADABLE) from error
    if doc.needs_pass:
        raise UserError(ERR_PASSWORD)
    if doc.page_count == 0:
        raise UserError(ERR_UNREADABLE)
    try:
        chars = sum(len("".join(page.get_text().split())) for page in doc)
    except Exception as error:
        raise UserError(ERR_UNREADABLE) from error
    if chars < MIN_TEXT_CHARS:
        raise UserError(ERR_SCAN)
    return doc


def span_bold(span: dict) -> bool:
    return bool(span["flags"] & pymupdf.TEXT_FONT_BOLD) or "bold" in span["font"].lower()


def read_lines(doc: pymupdf.Document) -> list[Line]:
    """Every non-empty text line, in reading order."""
    lines: list[Line] = []
    for page in doc:
        blocks = page.get_text("dict", flags=pymupdf.TEXTFLAGS_TEXT)["blocks"]
        for b, block in enumerate(blocks):
            for raw in block.get("lines", []):
                spans = [s for s in raw["spans"] if s["text"]]
                text = "".join(s["text"] for s in spans)
                if not text.strip():
                    continue
                main = max(spans, key=lambda s: len(s["text"].strip()))
                inked = [s for s in spans if s["text"].strip()]
                lines.append(
                    Line(page.number, b, pymupdf.Rect(raw["bbox"]), text, main["size"], all(map(span_bold, inked)), spans)
                )
    return lines


def band_of(line: Line, height: float) -> str | None:
    if line.bbox.y1 < height * BAND:
        return "top"
    if line.bbox.y0 > height * (1 - BAND):
        return "bottom"
    return None


def find_running(lines: list[Line], pages: int, height: float) -> tuple[set[str], list[Line], list[Line]]:
    """Headers, footers and page numbers: lines in the top/bottom bands that repeat across pages.

    Digits are masked so « Page 2 / 4 » repeats; a lone page number is removed even on a 1-page PDF.
    """
    seen: dict[tuple[str, str], set[int]] = defaultdict(set)
    first: dict[tuple[str, str], Line] = {}
    for line in lines:
        band = band_of(line, height)
        if band:
            key = (band, mask_digits(line.text))
            seen[key].add(line.page)
            # Keep the occurrence of the second page when there is one: « 1 / 1 » style ambiguity is rarer there.
            if key not in first or (first[key].page == 0 and line.page == 1):
                first[key] = line
    need = max(2, math.ceil(pages * 0.5))
    running: set[str] = set()
    header: list[Line] = []
    footer: list[Line] = []
    for key, on in seen.items():
        band, masked = key
        if (pages >= 2 and len(on) >= need) or PAGE_NUMBER_RE.match(masked):
            running.add(masked)
            (header if band == "top" else footer).append(first[key])
    header.sort(key=lambda l: (l.bbox.y0, l.bbox.x0))
    footer.sort(key=lambda l: (l.bbox.y0, l.bbox.x0))
    return running, header, footer


def weighted_median_size(lines: Iterable[Line]) -> float:
    sizes = [round(l.size, 1) for l in lines for _ in range(len(l.text.strip()))]
    return statistics.median(sizes) if sizes else 11.0


def call_spans(line: Line) -> Iterator[int]:
    """Footnote calls: small or superscript digit spans inside a body line."""
    for span in line.spans:
        text = span["text"].strip()
        if text.isdigit() and len(text) <= 3 and (
            span["flags"] & pymupdf.TEXT_FONT_SUPERSCRIPT or span["size"] <= line.size * 0.85
        ):
            yield int(text)


def find_footnotes(lines: list[Line], body_size: float, height: float) -> tuple[list[Footnote], list[int], set[int]]:
    """Footnotes are small lines in the lower part of a page starting with a number that is called in the body.

    Requiring the call keeps small table cells such as « 35 » out. Returns the notes, the calls in
    reading order, and the ids of lines that belong to notes.
    """
    calls = [(line.page, n) for line in lines for n in call_spans(line)]
    called = {n for _, n in calls}
    notes: list[Footnote] = []
    note_lines: set[int] = set()
    by_page: dict[int, list[Line]] = defaultdict(list)
    for line in lines:
        by_page[line.page].append(line)
    for page, page_lines in by_page.items():
        current: Footnote | None = None
        for line in sorted(page_lines, key=lambda l: (l.bbox.y0, l.bbox.x0)):
            small = line.size <= body_size * FOOTNOTE_RATIO and line.bbox.y0 > height * 0.5
            start = re.match(r"^\s*(\d{1,3})\s*([^\d\s].*)$", line.text)
            if small and start and int(start.group(1)) in called:
                current = Footnote(int(start.group(1)), page, norm(start.group(2)))
                notes.append(current)
                note_lines.add(id(line))
            elif small and current is not None and band_of(line, height) is None:
                current.text = norm(current.text + " " + line.text)
                note_lines.add(id(line))
            else:
                current = None
    noted = {(n.page, n.number) for n in notes}
    order = [n for page, n in calls if (page, n) in noted or n in {x.number for x in notes}]
    return notes, order, note_lines


def table_rects(doc: pymupdf.Document) -> dict[int, list[pymupdf.Rect]]:
    """Ruled tables per page, so bold table headers are not taken for document headings."""
    found: dict[int, list[pymupdf.Rect]] = {}
    for page in doc:
        try:
            found[page.number] = [pymupdf.Rect(t.bbox) for t in page.find_tables().tables]
        except Exception as error:  # table finder is best effort
            log.debug("find_tables failed on page %d: %r", page.number, error)
            found[page.number] = []
    return found


def find_headings(lines: list[Line], body_size: float, tables: dict[int, list[pymupdf.Rect]]) -> list[tuple[str, int]]:
    """Headings: short blocks clearly bigger than the body text, or bold single lines; level from numbering, then size."""
    blocks: dict[tuple[int, int], list[Line]] = defaultdict(list)
    for line in lines:
        blocks[(line.page, line.block)].append(line)
    found: list[tuple[str, float, int]] = []  # text, size, numbering depth (0 = none)
    for block in blocks.values():
        text = norm(" ".join(l.text for l in block))
        size = max(l.size for l in block)
        if len(block) > 3 or not text or len(text) > 150 or text.endswith((".", ",", ";", "!", "?")):
            continue
        if any(r.intersects(l.bbox) for l in block for r in tables.get(block[0].page, [])):
            continue
        numbered = HEADING_NUMBER_RE.match(text)
        bold = all(l.bold for l in block)
        big = size >= body_size * HEADING_RATIO
        bold_line = bold and len(block) == 1 and len(text) < 100 and (numbered or size >= body_size * 0.98)
        if big or bold_line:
            found.append((text, size, numbered.group(1).count(".") + 1 if numbered else 0))
    top_sizes = [s for _, s, d in found if d == 1]
    distinct = sorted({round(s, 1) for _, s, _ in found}, reverse=True)
    headings = []
    for text, size, depth in found:
        if depth:
            level = min(depth, 3)
        elif top_sizes:
            level = 1 if size >= min(top_sizes) * 0.97 else 2
        else:
            level = 1 if round(size, 1) == distinct[0] else 2
        headings.append((text, level))
    return headings


def find_line_joins(lines: list[Line]) -> set[tuple[str, str]]:
    """(last word, first word) of consecutive lines in a block: where pdf2docx may glue two words together."""
    joins = set()
    for a, b in zip(lines, lines[1:]):
        if a.page == b.page and a.block == b.block and a.text.split() and b.text.split():
            joins.add((norm(a.text).split()[-1], norm(b.text).split()[0]))
    return joins


def font_family(name: str) -> str:
    """« ABCDEF+Calibri-BoldItalic » -> « calibri »: the family without subset tag or style suffix."""
    name = re.sub(r"^[A-Z]{6}\+", "", name)
    name = re.sub(r"[-,](bold|italic|oblique|regular|roman|light|medium|semibold|black|book|it|bd|bi)+.*$", "", name, flags=re.I)
    name = re.sub(r"\s+(bold|italic|oblique|regular|light|medium|semibold)(\s+.*)?$", "", name, flags=re.I)
    name = re.sub(r"(PS|MT|PSMT)$", "", name)
    return re.sub(r"[\s_-]+", " ", re.sub(r"(?<=[a-z])(?=[A-Z])", " ", name)).strip().lower()


def analyse(doc: pymupdf.Document) -> Analysis:
    """Read the PDF with PyMuPDF: everything pdf2docx flattens into body text."""
    height = doc[0].rect.height
    lines = read_lines(doc)
    running, header, footer = find_running(lines, doc.page_count, height)
    body = [l for l in lines if mask_digits(l.text) not in running]
    body_size = weighted_median_size(body)
    notes, calls, note_lines = find_footnotes(body, body_size, height)
    prose = [l for l in body if id(l) not in note_lines]
    info = Analysis(doc.page_count, (doc[0].rect.width, height), body_size, running, header, footer)
    info.headings = find_headings(prose, body_size, table_rects(doc))
    info.footnotes, info.calls = notes, calls
    info.line_joins = find_line_joins(lines)
    for line in lines:
        for span in line.spans:
            info.serif_fonts.setdefault(font_family(span["font"]), bool(span["flags"] & pymupdf.TEXT_FONT_SERIFED))
    if body:
        info.body_top = min(l.bbox.y0 for l in body)
        info.body_bottom = max(l.bbox.y1 for l in body)
    if prose:
        lengths = sorted(len(norm(l.text)) for l in prose)
        info.line_chars = max(20, lengths[int(len(lengths) * 0.9)])
        left, right = min(l.bbox.x0 for l in prose), max(l.bbox.x1 for l in prose)
        info.centered = {
            norm(l.text)
            for l in prose
            if l.bbox.x0 > left + 10 and abs((l.bbox.x0 + l.bbox.x1) / 2 - (left + right) / 2) < (right - left) * 0.03
        }
    log.debug("body %.1fpt, running %s, headings %s, notes %s", body_size, running, info.headings, notes)
    return info


# ---------------------------------------------------------------- docx helpers


def ptext(p) -> str:
    """Visible text of a w:p element (runs, hyperlinks, tabs)."""
    out = []
    for el in p.iter(qn("w:t"), qn("w:tab")):
        out.append((el.text or "") if el.tag == qn("w:t") else "\t")
    return "".join(out)


def body_paragraphs(doc: DocxDocument) -> list:
    """Top-level paragraphs of the body (not in tables)."""
    return [el for el in doc.element.body if el.tag == qn("w:p")]


def remove(el) -> None:
    el.getparent().remove(el)


def is_empty(p) -> bool:
    return p.tag == qn("w:p") and not ptext(p).strip() and not any(p.iter(qn("w:drawing"), qn("w:pict"), qn("w:footnoteReference")))


def style_of(p) -> str | None:
    el = p.find(qn("w:pPr") + "/" + qn("w:pStyle"))
    return el.get(qn("w:val")) if el is not None else None


def set_text(t, value: str) -> None:
    t.text = value
    t.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")


def strip_prefix(p, count: int) -> None:
    """Remove the first `count` visible characters (a typed bullet, a footnote number) and the tabs that follow them."""
    for el in list(p.iter(qn("w:t"), qn("w:tab"))):
        if count <= 0:
            break
        if el.tag == qn("w:tab"):
            remove(el)
            count -= 1
            continue
        text = el.text or ""
        set_text(el, text[count:])
        count -= len(text)
    first = next(p.iter(qn("w:t")), None)
    if first is not None:
        set_text(first, (first.text or "").lstrip())


def split_paragraph(p, offset: int):
    """Cut p after `offset` visible characters; the tail goes into a new paragraph right after it.

    Only top-level runs are cut (pdf2docx headings never sit in hyperlinks).
    """
    tail = OxmlElement("w:p")
    ppr = p.find(qn("w:pPr"))
    if ppr is not None:
        tail.append(copy.deepcopy(ppr))
    seen = 0
    for child in list(p):
        if child.tag == qn("w:pPr"):
            continue
        length = len(ptext(child))
        if seen >= offset:
            tail.append(child)
        elif seen + length > offset and child.tag == qn("w:r"):
            clone = copy.deepcopy(child)
            keep = offset - seen
            for t in child.iter(qn("w:t")):
                set_text(t, (t.text or "")[:keep])
            for t in clone.iter(qn("w:t")):
                set_text(t, (t.text or "")[keep:].lstrip())
            tail.append(clone)
        seen += length
    p.addnext(tail)
    return tail


def append_paragraph(a, b) -> None:
    """Move b's content to the end of a, with one space between them."""
    a_text, b_text = ptext(a), ptext(b)
    if a_text and b_text and not a_text[-1].isspace() and not b_text[0].isspace() and not a_text.endswith(("-", "‑")):
        last = list(a.iter(qn("w:t")))
        if last:
            set_text(last[-1], (last[-1].text or "") + " ")
    for child in list(b):
        if child.tag != qn("w:pPr"):
            a.append(child)
    remove(b)


def set_style(p, style_id: str) -> None:
    p.get_or_add_pPr().style = style_id  # python-docx keeps pPr children in schema order


def drop(ppr, tag: str) -> None:
    for el in ppr.findall(qn(tag)):
        ppr.remove(el)


# ---------------------------------------------------------------- repairs (one per spec item)


def remove_section_breaks(doc: DocxDocument) -> None:
    """pdf2docx makes one section per page: keep only the body's last sectPr so the text flows."""
    for p in body_paragraphs(doc):
        ppr = p.find(qn("w:pPr"))
        if ppr is not None and ppr.find(qn("w:sectPr")) is not None:
            drop(ppr, "w:sectPr")
            if is_empty(p):
                remove(p)
    for br in list(doc.element.body.iter(qn("w:br"))):
        if br.get(qn("w:type")) == "page":
            remove(br)


def restore_line_spaces(doc: DocxDocument, joins: set[tuple[str, str]]) -> int:
    """pdf2docx glues two lines without a space when the PDF line had no trailing space (« mise àjour »)."""
    fixed = 0
    for p in doc.element.body.iter(qn("w:p")):
        texts = [t for t in p.iter(qn("w:t")) if t.text]
        for a, b in zip(texts, texts[1:]):
            if a.text[-1].isspace() or b.text[0].isspace() or not a.text.split() or not b.text.split():
                continue
            if (norm(a.text).split()[-1], norm(b.text).split()[0]) in joins:
                set_text(a, a.text + " ")
                fixed += 1
    return fixed


def remove_running(doc: DocxDocument, running: set[str]) -> int:
    """Running headers, footers and page numbers are not prose: out of the body."""
    removed = 0
    for p in body_paragraphs(doc):
        text = ptext(p)
        if text.strip() and mask_digits(text) in running:
            remove(p)
            removed += 1
    return removed


def part_xml(part):
    """XML root of a part; python-docx loads footnotes.xml as a plain blob part."""
    return part.element if hasattr(part, "element") else parse_xml(part.blob)


def footnotes_part(doc: DocxDocument):
    """The word/footnotes.xml part, created with Word's two separator notes when missing."""
    for rel in doc.part.rels.values():
        if rel.reltype == RT.FOOTNOTES:
            return rel.target_part
    xml = (
        f"<w:footnotes {nsdecls('w', 'r')}>"
        '<w:footnote w:type="separator" w:id="-1"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>'
        "<w:r><w:separator/></w:r></w:p></w:footnote>"
        '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>'
        "<w:r><w:continuationSeparator/></w:r></w:p></w:footnote></w:footnotes>"
    )
    part = XmlPart(PackURI("/word/footnotes.xml"), CT.WML_FOOTNOTES, parse_xml(xml), doc.part.package)
    doc.part.relate_to(part, RT.FOOTNOTES)
    return part


def run_size(run) -> int | None:
    sz = run.find(qn("w:rPr") + "/" + qn("w:sz"))
    return int(sz.get(qn("w:val"))) if sz is not None else None


def is_call_run(run, number: int, previous) -> bool:
    """A run that holds only the footnote number, raised or smaller than the text before it."""
    if run.tag != qn("w:r") or ptext(run).strip() != str(number):
        return False
    rpr = run.find(qn("w:rPr"))
    if rpr is not None and rpr.find(qn("w:vertAlign")) is not None:
        return True
    mine, before = run_size(run), run_size(previous) if previous is not None else None
    return mine is not None and before is not None and mine < before


def replace_calls(doc: DocxDocument, calls: list[int]) -> list[tuple[int, int]]:
    """Turn the typed superscript numbers into w:footnoteReference runs; returns (pdf number, footnote id)."""
    done: list[tuple[int, int]] = []
    pending = list(calls)
    for p in doc.element.body.iter(qn("w:p")):
        runs = list(p.iter(qn("w:r")))
        for previous, run in zip([None, *runs], runs):
            if not pending or not is_call_run(run, pending[0], previous):
                continue
            note_id = len(done) + 1
            ref = OxmlElement("w:r")
            rpr = copy.deepcopy(previous.find(qn("w:rPr"))) if previous is not None and previous.find(qn("w:rPr")) is not None else OxmlElement("w:rPr")
            drop(rpr, "w:highlight")
            rpr.get_or_add_vertAlign().set(qn("w:val"), "superscript")
            ref.append(rpr)
            el = OxmlElement("w:footnoteReference")
            el.set(qn("w:id"), str(note_id))
            ref.append(el)
            run.addprevious(ref)
            remove(run)
            done.append((pending.pop(0), note_id))
    return done


def take_note_paragraphs(doc: DocxDocument, note: Footnote) -> list | None:
    """The body paragraph(s) holding « n text » for this note, removed from the body."""
    target = squash(f"{note.number}{note.text}")
    paragraphs = body_paragraphs(doc)
    for i, p in enumerate(paragraphs):
        got = squash(ptext(p))
        if not got or not target.startswith(got) or not got.startswith(str(note.number)):
            continue
        taken = [p]
        while got != target and i + len(taken) < len(paragraphs):
            nxt = squash(ptext(paragraphs[i + len(taken)]))
            if not nxt or not target.startswith(got + nxt):
                break
            got += nxt
            taken.append(paragraphs[i + len(taken)])
        if got == target:
            for q in taken[1:]:
                append_paragraph(taken[0], q)
            remove(taken[0])
            return [taken[0]]
    return None


def make_footnotes(doc: DocxDocument, info: Analysis, warnings: list[str]) -> int:
    """Typed notes at page bottom become real Word footnotes: reference in the text, note in footnotes.xml."""
    if not info.footnotes:
        return 0
    calls = replace_calls(doc, info.calls)
    if len(calls) < len(info.footnotes):
        warnings.append(f"{len(info.footnotes) - len(calls)} appel(s) de note introuvable(s) dans le texte.")
    notes_left = list(info.footnotes)
    root = footnotes_part(doc).element
    for number, note_id in calls:
        note = next((n for n in notes_left if n.number == number), None)
        if note is None:
            continue
        notes_left.remove(note)
        taken = take_note_paragraphs(doc, note)
        if taken:
            p = taken[0]
            strip_prefix(p, len(str(note.number)))
            ppr = p.find(qn("w:pPr"))
            if ppr is not None:
                for tag in ("w:spacing", "w:ind", "w:jc"):
                    drop(ppr, tag)
        else:
            warnings.append(f"Texte de la note {number} introuvable : recréé sans mise en forme.")
            p = OxmlElement("w:p")
            r = OxmlElement("w:r")
            t = OxmlElement("w:t")
            set_text(t, note.text)
            r.append(t)
            p.append(r)
        first = next(p.iter(qn("w:t")), None)
        if first is not None and not (first.text or "").startswith(" "):
            set_text(first, " " + (first.text or ""))
        ref = parse_xml(f'<w:r {nsdecls("w")}><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteRef/></w:r>')
        ppr = p.find(qn("w:pPr"))
        (ppr.addnext if ppr is not None else lambda el: p.insert(0, el))(ref)
        footnote = OxmlElement("w:footnote")
        footnote.set(qn("w:id"), str(note_id))
        footnote.append(p)
        root.append(footnote)
    for note in notes_left:  # notes whose call was not found stay out of the body but are reported
        if take_note_paragraphs(doc, note):
            warnings.append(f"Note {note.number} sans appel dans le texte : retirée du corps.")
    return len(calls)


def apply_headings(doc: DocxDocument, headings: list[tuple[str, int]], warnings: list[str]) -> int:
    """Heading 1/2/3 styles on the heading paragraphs, split from a paragraph they were glued to."""
    todo = list(headings)
    applied = 0
    for p in body_paragraphs(doc):
        text = norm(ptext(p))
        if not text or not todo:
            continue
        match = next(((h, lvl) for h, lvl in todo if text == h or text.startswith(h + " ")), None)
        if match is None:
            continue
        heading, level = match
        todo.remove(match)
        if text != heading:
            raw = ptext(p)
            offset = len(raw) - len(raw.lstrip()) + _raw_offset(raw.lstrip(), heading)
            split_paragraph(p, offset)
        set_style(p, f"Heading{level}")
        p.get_or_add_pPr().keepNext_val = True
        applied += 1
    for heading, _ in todo:
        warnings.append(f"Titre non retrouvé dans le document : « {heading[:60]} ».")
    return applied


def _raw_offset(raw: str, heading: str) -> int:
    """Position in raw text right after the normalized heading (raw may hold double spaces)."""
    count = 0
    for i, ch in enumerate(raw):
        if count >= len(squash(heading)):
            return i
        if not ch.isspace():
            count += 1
    return len(raw)


def new_numbering(doc: DocxDocument, num_id: str) -> str:
    """A fresh w:num on the same list definition, restarting at 1, so each numbered list counts from 1."""
    numbering = doc.part.numbering_part.element
    base = numbering.find(f"{qn('w:num')}[@{qn('w:numId')}='{num_id}']")
    abstract = base.find(qn("w:abstractNumId")).get(qn("w:val"))
    new_id = str(max(int(n.get(qn("w:numId"))) for n in numbering.findall(qn("w:num"))) + 1)
    numbering.append(
        parse_xml(
            f'<w:num {nsdecls("w")} w:numId="{new_id}"><w:abstractNumId w:val="{abstract}"/>'
            '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>'
        )
    )
    return new_id


def style_num_id(doc: DocxDocument, style_name: str) -> str | None:
    num = doc.styles[style_name].element.find(qn("w:pPr") + "/" + qn("w:numPr") + "/" + qn("w:numId"))
    return num.get(qn("w:val")) if num is not None else None


LIST_HANG = 357  # twips, 0.63 cm: Word's default gap between the marker and the item text


def twips(ppr, attr: str) -> int | None:
    """An w:ind attribute in twips, None when absent."""
    ind = ppr.find(qn("w:ind")) if ppr is not None else None
    value = ind.get(qn(attr)) if ind is not None else None
    try:
        return int(value) if value is not None else None
    except ValueError:
        return None


def set_ind(ppr, **values: int | None) -> None:
    """Set (or remove, with None) w:ind attributes in twips; python-docx keeps w:ind in schema order."""
    ind = ppr.get_or_add_ind()
    for name, value in values.items():
        if value is None:
            ind.attrib.pop(qn(f"w:{name}"), None)
        else:
            ind.set(qn(f"w:{name}"), str(value))


def set_list_indent(ppr) -> None:
    """Marker where pdf2docx put the typed marker, text one hanging indent further, as in the PDF.

    Without an explicit indent the list definition puts the marker on the page margin, left of the body text.
    """
    marker = twips(ppr, "w:left") or 0
    set_ind(ppr, left=marker + LIST_HANG, hanging=LIST_HANG, firstLine=None)


def apply_lists(doc: DocxDocument) -> int:
    """Typed « • » and « 1. » paragraphs become List Bullet / List Number paragraphs without the typed marker."""
    paragraphs = [p for p in body_paragraphs(doc) if not (style_of(p) or "").startswith("Heading")]
    kinds = []
    for p in paragraphs:
        text = ptext(p)
        kinds.append("bullet" if BULLET_RE.match(text) and len(text.strip()) > 1 else "number" if NUMBERED_ITEM_RE.match(text) else None)
    # A lone « 1. » paragraph is more likely prose than a list: numbered items need a neighbour.
    for i, kind in enumerate(kinds):
        if kind == "number" and "number" not in kinds[max(0, i - 1) : i] + kinds[i + 1 : i + 2]:
            kinds[i] = None
    lists = 0
    previous = None
    number_id = style_num_id(doc, "List Number")
    for p, kind in zip(paragraphs, kinds):
        if kind is None:
            previous = None
            continue
        pattern = BULLET_RE if kind == "bullet" else NUMBERED_ITEM_RE
        strip_prefix(p, pattern.match(ptext(p)).end())
        set_style(p, "ListBullet" if kind == "bullet" else "ListNumber")
        ppr = p.get_or_add_pPr()
        set_list_indent(ppr)
        starts = kind != previous or p.getprevious() is None or p.getprevious().tag != qn("w:p")
        if starts:
            lists += 1
            if kind == "number" and number_id:
                current_num = new_numbering(doc, number_id) if lists > 1 else number_id
        if kind == "number" and number_id and current_num != number_id:
            num_pr = ppr.get_or_add_numPr()
            num_pr.get_or_add_ilvl().val = 0
            num_pr.get_or_add_numId().val = int(current_num)
        previous = kind
    return lists


def next_content(el):
    """Next sibling that is not an empty paragraph, and the empty paragraphs skipped on the way."""
    skipped = []
    nxt = el.getnext()
    while nxt is not None and is_empty(nxt):
        skipped.append(nxt)
        nxt = nxt.getnext()
    return nxt, skipped


def row_texts(tr) -> list[str]:
    return [norm(ptext(tc)) for tc in tr.findall(qn("w:tc"))]


def merge_tables(doc: DocxDocument) -> int:
    """A table cut by a page break comes back as one table; a header row repeated on the new page is dropped."""
    merged = 0
    for tbl in [el for el in doc.element.body if el.tag == qn("w:tbl")]:
        if tbl.getparent() is None:
            continue
        while True:
            nxt, skipped = next_content(tbl)
            if nxt is None or nxt.tag != qn("w:tbl"):
                break
            rows, more = tbl.findall(qn("w:tr")), nxt.findall(qn("w:tr"))
            if not rows or not more or len(row_texts(rows[0])) != len(row_texts(more[0])):
                break
            if row_texts(more[0]) == row_texts(rows[0]):
                remove(more[0])
                trpr = rows[0].find(qn("w:trPr"))
                if trpr is None:
                    trpr = OxmlElement("w:trPr")
                    rows[0].insert(0, trpr)
                if trpr.find(qn("w:tblHeader")) is None:
                    trpr.append(OxmlElement("w:tblHeader"))
                more = more[1:]
            for tr in more:
                tbl.append(tr)
            for el in [*skipped, nxt]:
                remove(el)
            merged += 1
    return merged


def is_prose(p) -> bool:
    return p is not None and p.tag == qn("w:p") and (style_of(p) or "Normal") in ("Normal", "ListBullet", "ListNumber")


def join_paragraphs(doc: DocxDocument) -> int:
    """Re-join a paragraph cut by a page or line break: the first does not end a sentence, the next continues it."""
    joined = 0
    p = doc.element.body[0] if len(doc.element.body) else None
    while p is not None:
        nxt, skipped = next_content(p)
        a_text = ptext(p).rstrip() if p.tag == qn("w:p") else ""
        continues = False
        if a_text and is_prose(p) and is_prose(nxt) and (style_of(nxt) or "Normal") == "Normal":
            b_text = ptext(nxt).lstrip()
            continues = bool(b_text) and not a_text.endswith(SENTENCE_END) and (
                b_text[0].islower() or a_text.endswith((",", "-", "‑"))
            )
        if continues:
            for el in skipped:
                remove(el)
            append_paragraph(p, nxt)
            joined += 1
            continue
        p = p.getnext()
    return joined


def dominant(values: Iterable[tuple[object, int]]) -> object | None:
    """Most frequent value, weighted by text length."""
    counts: Counter = Counter()
    for value, weight in values:
        counts[value] += weight
    return counts.most_common(1)[0][0] if counts else None


def alignment(p) -> str:
    el = p.find(qn("w:pPr") + "/" + qn("w:jc"))
    return el.get(qn("w:val")) if el is not None else "left"


def normalize_body_layout(doc: DocxDocument, info: Analysis) -> None:
    """pdf2docx guesses alignment and indents line by line, so body paragraphs disagree with each other.

    Multi-line body paragraphs take the document's dominant alignment and are never centered; a short
    paragraph stays centered only if its line was centered in the PDF. Left/right indents within 6 pt
    of the dominant ones are measurement noise; a multi-line paragraph wider than the body (indent below
    the dominant one) is a pdf2docx misreading, while a wider indent (a quotation) is kept.
    """
    body = [p for p in body_paragraphs(doc) if (style_of(p) or "Normal") == "Normal" and ptext(p).strip()]
    long = [p for p in body if len(norm(ptext(p))) > info.line_chars]
    align = dominant((alignment(p), len(ptext(p))) for p in long if alignment(p) != "center") or "left"
    left = dominant((twips(p.find(qn("w:pPr")), "w:left") or 0, len(ptext(p))) for p in body)
    right = dominant((twips(p.find(qn("w:pPr")), "w:right") or 0, len(ptext(p))) for p in long)
    for p in body:
        ppr = p.get_or_add_pPr()
        if p in long or (alignment(p) == "center" and norm(ptext(p)) not in info.centered):
            ppr.jc_val = WD_ALIGN_PARAGRAPH.from_xml(align)
        for attr, target in (("left", left), ("right", right)):
            mine = twips(ppr, f"w:{attr}") or 0
            if target is not None and mine != target and (abs(mine - target) <= 120 or (p in long and mine < target)):
                set_ind(ppr, **{attr: target})


def add_field(p, instr: str) -> None:
    """A PAGE / NUMPAGES field, recomputed by Word and LibreOffice on each page."""
    p.append(parse_xml(f'<w:fldSimple {nsdecls("w")} w:instr=" {instr} "><w:r><w:t>1</w:t></w:r></w:fldSimple>'))


def fill_band(paragraph, lines: list[Line], total: int, width: float, serif: dict[str, bool]) -> None:
    """Rebuild a header/footer paragraph: text kept, page numbers turned into fields."""
    paragraph.text = ""
    centre = statistics.mean((l.bbox.x0 + l.bbox.x1) / 2 for l in lines)
    paragraph.alignment = (
        WD_ALIGN_PARAGRAPH.RIGHT if min(l.bbox.x0 for l in lines) > width * 0.55
        else WD_ALIGN_PARAGRAPH.CENTER if abs(centre - width / 2) < width * 0.08
        else WD_ALIGN_PARAGRAPH.LEFT
    )
    for i, line in enumerate(lines):
        if i:
            paragraph.add_run("\t")
        page_done = False
        for token in re.split(r"(\d+)", norm(line.text)):
            if token.isdigit() and (int(token) == line.page + 1 and not page_done):
                add_field(paragraph._p, "PAGE")
                page_done = True
            elif token.isdigit() and int(token) == total:
                add_field(paragraph._p, "NUMPAGES")
            elif token:
                run = paragraph.add_run(token)
                run.font.size = Pt(round(line.size, 1))
                run.font.name = map_font(line.spans[0]["font"], serif)
    for run_el in paragraph._p.iter(qn("w:r")):  # field runs get the band's size too
        rpr = run_el.find(qn("w:rPr"))
        if rpr is None:
            rpr = OxmlElement("w:rPr")
            run_el.insert(0, rpr)
            sz = OxmlElement("w:sz")
            sz.set(qn("w:val"), str(round(lines[0].size * 2)))
            rpr.append(sz)


def make_header_footer(doc: DocxDocument, info: Analysis) -> None:
    """Running header/footer recreated as real Word header/footer, margins set to where the body was."""
    section = doc.sections[0]
    width, height = info.page_size
    if info.header:
        section.header.is_linked_to_previous = False
        fill_band(section.header.paragraphs[0], info.header, info.pages, width, info.serif_fonts)
        section.header_distance = Pt(max(min(l.bbox.y0 for l in info.header) - 2, 12))
        section.top_margin = Pt(max(info.body_top - 2, max(l.bbox.y1 for l in info.header) + 4))
    if info.footer:
        section.footer.is_linked_to_previous = False
        fill_band(section.footer.paragraphs[0], info.footer, info.pages, width, info.serif_fonts)
        section.footer_distance = Pt(max(height - max(l.bbox.y1 for l in info.footer) - 2, 12))
        section.bottom_margin = Pt(max(height - info.body_bottom - 2, height - min(l.bbox.y0 for l in info.footer) + 4))
    if info.header:
        # The gap pdf2docx left above the first paragraph stood for the header, now in the margin.
        paragraphs = body_paragraphs(doc)
        while paragraphs and is_empty(paragraphs[0]) and paragraphs[0].getnext() is not None:
            remove(paragraphs.pop(0))
        if paragraphs:
            spacing = paragraphs[0].find(qn("w:pPr") + "/" + qn("w:spacing"))
            if spacing is not None:
                spacing.set(qn("w:before"), "0")


# ---------------------------------------------------------------- fonts

KNOWN_FONTS = [
    (("calibri", "carlito"), "Carlito"),
    (("cambria", "caladea"), "Caladea"),
    (("arial", "helvetica", "nimbus sans", "liberation sans", "arimo"), "Liberation Sans"),
    (("times", "nimbus roman", "liberation serif", "tinos"), "Liberation Serif"),
    (("courier", "nimbus mono", "liberation mono", "cousine"), "Liberation Mono"),
    (("dejavu sans mono",), "DejaVu Sans Mono"),
    (("dejavu serif",), "DejaVu Serif"),
    (("dejavu sans", "dejavu"), "DejaVu Sans"),
    (("symbol", "wingdings", "webdings"), "DejaVu Sans"),  # bullets: see fix_bullet_glyphs
]
SERIF_HINTS = ("serif", "roman", "garamond", "georgia", "palatino", "minion", "baskerville", "bodoni", "didot",
               "century", "book antiqua", "constantia", "cambria", "times", "charter", "caslon", "bookman", "source serif")
MONO_HINTS = ("mono", "consol", "code", "courier", "typewriter")


def map_font(name: str, serif: dict[str, bool]) -> str:
    """Map a PDF font (often a subset) to a complete font installed next to LibreOffice."""
    family = font_family(name)
    for prefixes, target in KNOWN_FONTS:
        if family.startswith(prefixes):
            return target
    if any(h in family for h in MONO_HINTS):
        return "Liberation Mono"
    if "sans" in family:
        return "Liberation Sans"
    if any(h in family for h in SERIF_HINTS) or serif.get(family, False):
        return "Liberation Serif"
    return "Liberation Sans"


def normalize_fonts(doc: DocxDocument, serif: dict[str, bool]) -> None:
    """Every w:rFonts (body, styles, header, footer, notes) names an installed font; theme fonts become explicit."""
    for rid, rel in list(doc.part.rels.items()):
        if rel.reltype.endswith("/stylesWithEffects"):  # Word 2010 leftover nobody reads, with its own fonts
            doc.part.drop_rel(rid)
    roots = [doc.element, doc.styles.element, doc.part.numbering_part.element]
    roots += [part_xml(rel.target_part) for rel in doc.part.rels.values() if rel.reltype in (RT.HEADER, RT.FOOTER, RT.FOOTNOTES)]
    for root in roots:
        for el in root.iter(qn("w:rFonts")):
            current = el.get(qn("w:ascii")) or el.get(qn("w:hAnsi")) or el.get(qn("w:eastAsia")) or el.get(qn("w:cs"))
            for theme in ("w:asciiTheme", "w:hAnsiTheme", "w:eastAsiaTheme", "w:cstheme"):
                el.attrib.pop(qn(theme), None)
            target = map_font(current, serif) if current else "Carlito"  # python-docx's theme font is Calibri
            for attr in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
                el.set(qn(attr), target)


SYMBOL_BULLETS = {"": "•", "": "▪", "": "◆", "": "◆", "": "➢", "": "✓"}


def fix_bullet_glyphs(doc: DocxDocument) -> None:
    """Word's bullets are private-use Symbol/Wingdings codes: tofu once the font is DejaVu Sans, so use the real characters."""
    for text in doc.part.numbering_part.element.iter(qn("w:lvlText")):
        value = text.get(qn("w:val")) or ""
        if any("" <= ch <= "" for ch in value):
            text.set(qn("w:val"), "".join(SYMBOL_BULLETS.get(ch, "•") if "" <= ch <= "" else ch for ch in value))


# ---------------------------------------------------------------- to-docx


def convert(pdf_path: str, docx_path: str) -> None:
    """pdf2docx rebuilds layout and runs; never a raw text dump."""
    from pdf2docx import Converter

    converter = Converter(pdf_path)
    try:
        converter.convert(docx_path, multi_processing=False)
    finally:
        converter.close()


def to_docx(pdf_path: str, out_path: str) -> dict:
    """Convert then repair; returns the stats line."""
    pdf = open_pdf(pdf_path)
    info = analyse(pdf)
    pdf.close()
    with tempfile.TemporaryDirectory() as tmp:
        raw = str(Path(tmp) / "raw.docx")
        try:
            convert(pdf_path, raw)
            doc = Document(raw)
        except Exception as error:
            log.exception("pdf2docx failed")
            raise UserError(ERR_UNREADABLE) from error
    warnings: list[str] = []
    remove_section_breaks(doc)
    restore_line_spaces(doc, info.line_joins)
    remove_running(doc, info.running)
    footnotes = make_footnotes(doc, info, warnings)
    headings = apply_headings(doc, info.headings, warnings)
    lists = apply_lists(doc)
    merge_tables(doc)
    join_paragraphs(doc)
    normalize_body_layout(doc, info)
    make_header_footer(doc, info)
    fix_bullet_glyphs(doc)
    normalize_fonts(doc, info.serif_fonts)
    doc.save(out_path)
    return {
        "pages": info.pages,
        "headings": headings,
        "tables": len(doc.tables),
        "footnotes": footnotes,
        "lists": lists,
        "header": bool(info.header),
        "footer": bool(info.footer),
        "warnings": warnings,
    }


# ---------------------------------------------------------------- check


def docx_texts(path: str) -> tuple[list[str], int, int]:
    """Texts the final PDF must contain (paragraphs, table cells, footnotes), plus table and footnote counts."""
    try:
        doc = Document(path)
    except Exception as error:
        raise UserError(ERR_DOCX) from error
    texts = [ptext(p) for p in doc.element.body.iter(qn("w:p"))]
    notes = 0
    for rel in doc.part.rels.values():
        if rel.reltype == RT.FOOTNOTES:
            for note in part_xml(rel.target_part).iter(qn("w:footnote")):
                if note.get(qn("w:type")) in (None, "normal"):
                    notes += 1
                    texts += [ptext(p) for p in note.iter(qn("w:p"))]
    tables = sum(1 for el in doc.element.body.iter(qn("w:tbl")))
    return [t for t in texts if t.strip()], tables, notes


def pdf_words(doc: pymupdf.Document) -> Counter:
    """Words of the PDF, counted both with line-end hyphens removed (« exem-/ple ») and kept (« peut-/être »)."""
    text = unicodedata.normalize("NFKC", "\n".join(page.get_text() for page in doc)).replace("\xad", "")
    joined = re.sub(r"-\s*\n\s*", "", text)
    return Counter(words(joined)) | Counter(words(text))


def check_words(texts: list[str], pdf: pymupdf.Document) -> tuple[list[str], list[str]]:
    """Problems and missing words: overall ≥ 98 % of words found, and no paragraph mostly missing."""
    available = pdf_words(pdf)
    vocabulary = set(available)
    problems, missing = [], []
    total = 0
    for text in texts:
        mine = words(text)
        total += len(mine)
        for w in mine:
            if available[w] > 0:
                available[w] -= 1
            else:
                missing.append(w)
        if len(mine) >= 3 and sum(w in vocabulary for w in mine) < len(mine) / 2:
            problems.append(f"Paragraphe absent du PDF : « {norm(text)[:60]} »")
    if total and (total - len(missing)) / total < WORDS_FOUND_MIN:
        share = 100 * (total - len(missing)) / total
        problems.append(f"Texte manquant dans le PDF : {share:.1f} % des mots retrouvés ; absents : {', '.join(missing[:20])}")
    return problems, missing


def check_glyphs(pdf: pymupdf.Document) -> list[str]:
    """No U+FFFD, no .notdef glyph (tofu), no font left out of the file."""
    problems = []
    bad = 0
    for page in pdf:
        for span in page.get_texttrace():
            for unicode, glyph, *_ in span["chars"]:
                if unicode == 0xFFFD or (glyph == 0 and not chr(unicode).isspace()):
                    bad += 1
    if bad:
        problems.append(f"{bad} caractère(s) impossible(s) à afficher (� ou carré vide).")
    missing = sorted({f[3] for page in pdf for f in page.get_fonts() if f[1] == "n/a" and f[2] != "Type3"})
    if missing:
        problems.append(f"Police(s) non incorporée(s) : {', '.join(missing)}.")
    return problems


def check_overlaps(pdf: pymupdf.Document) -> list[str]:
    """Two text lines drawn on top of each other mean the layout broke."""
    problems = []
    for page in pdf:
        lines = [l for l in read_lines_page(page)]
        for i, (a_box, a_text) in enumerate(lines):
            for b_box, b_text in lines[i + 1 :]:
                inter = a_box & b_box
                if inter.is_empty or inter.height < 2 or inter.width < 2:
                    continue
                smaller = min(a_box.get_area(), b_box.get_area())
                if smaller and inter.get_area() / smaller > 0.25:
                    problems.append(f"Texte superposé page {page.number + 1} : « {a_text[:30]} » / « {b_text[:30]} »")
                    break
            if len(problems) >= 5:
                return problems
    return problems


def read_lines_page(page: pymupdf.Page) -> list[tuple[pymupdf.Rect, str]]:
    out = []
    for block in page.get_text("dict", flags=pymupdf.TEXTFLAGS_TEXT)["blocks"]:
        for line in block.get("lines", []):
            text = "".join(s["text"] for s in line["spans"]).strip()
            if text:
                out.append((pymupdf.Rect(line["bbox"]), text))
    return out


def count_pdf_tables(pdf: pymupdf.Document) -> int:
    """Ruled tables first; borderless ones only show up with the text strategy."""
    count = 0
    for strategy in ("lines", "text"):
        found = 0
        for page in pdf:
            try:
                found += len(page.find_tables(strategy=strategy).tables)
            except Exception as error:
                log.debug("find_tables(%s) failed: %r", strategy, error)
        count = max(count, found)
        if count:
            break
    return count


def check(pdf_path: str, docx_path: str) -> dict:
    """Verify the exported PDF before it goes back to the person."""
    try:
        pdf = pymupdf.open(pdf_path, filetype="pdf")
        if pdf.needs_pass:
            raise UserError(ERR_PASSWORD)
    except UserError:
        raise
    except Exception as error:
        raise UserError(ERR_UNREADABLE) from error
    texts, tables, notes = docx_texts(docx_path)
    problems, _ = check_words(texts, pdf)
    problems += check_glyphs(pdf)
    problems += check_overlaps(pdf)
    if tables:
        seen = count_pdf_tables(pdf)
        if seen < tables:
            problems.append(f"Tableaux : {tables} attendu(s), {seen} trouvé(s) dans le PDF.")
    if notes:
        lines = read_lines(pdf)
        size = weighted_median_size(lines)
        found, _, _ = find_footnotes(lines, size, pdf[0].rect.height)
        if len(found) < notes:
            problems.append(f"Notes de bas de page : {notes} attendue(s), {len(found)} trouvée(s) dans le PDF.")
    return {"ok": not problems, "problems": problems}


# ---------------------------------------------------------------- CLI


USAGE = "usage: pdftool.py to-docx <in.pdf> <out.docx> | pdftool.py check <final.pdf> <source.docx>"


def main(argv: list[str]) -> int:
    logging.basicConfig(stream=sys.stderr, level=logging.DEBUG if "PDFTOOL_DEBUG" in __import__("os").environ else logging.WARNING)
    out = sys.stdout
    if hasattr(out, "reconfigure"):
        out.reconfigure(encoding="utf-8")
    if len(argv) != 3 or argv[0] not in ("to-docx", "check"):
        print(USAGE, file=sys.stderr)
        return 64
    command, first, second = argv
    try:
        # Libraries print progress to stdout: keep it for our single JSON line.
        with contextlib.redirect_stdout(sys.stderr):
            result = to_docx(first, second) if command == "to-docx" else check(first, second)
    except UserError as error:
        out.write(json.dumps({"error": str(error)}, ensure_ascii=False) + "\n")
        return 2
    out.write(json.dumps(result, ensure_ascii=False) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
