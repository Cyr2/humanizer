"""Tests for pdftool.py on test/fixtures/rapport.pdf (see make_fixture.py for what the fixture holds).

Run from the repo root: python -m unittest apps/server/pdf/test_pdftool.py
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

import pymupdf
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn

HERE = Path(__file__).resolve().parent
TOOL = HERE / "pdftool.py"
FIXTURE = HERE.parent / "test" / "fixtures" / "rapport.pdf"
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
INSTALLED = {"Carlito", "Caladea", "Liberation Sans", "Liberation Serif", "Liberation Mono", "DejaVu Sans", "DejaVu Serif", "DejaVu Sans Mono"}


def run(*args: str) -> tuple[int, dict]:
    """Run the CLI; stdout must be exactly one JSON line."""
    done = subprocess.run([sys.executable, str(TOOL), *args], capture_output=True, text=True, encoding="utf-8")
    lines = done.stdout.splitlines()
    assert len(lines) == 1, f"stdout must be one JSON line, got: {done.stdout!r}\nstderr: {done.stderr[-2000:]}"
    return done.returncode, json.loads(lines[0])


def text_of(p) -> str:
    return "".join(t.text or "" for t in p.iter(qn("w:t")))


class ToDocx(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp = tempfile.TemporaryDirectory()
        cls.out = Path(cls.tmp.name) / "rapport.docx"
        cls.code, cls.stats = run("to-docx", str(FIXTURE), str(cls.out))
        cls.doc = Document(str(cls.out))
        with zipfile.ZipFile(cls.out) as z:
            cls.parts = {name: z.read(name).decode("utf-8") for name in z.namelist() if name.endswith((".xml", ".rels"))}
        cls.body = [p for p in cls.doc.element.body if p.tag == qn("w:p")]
        cls.texts = [text_of(p) for p in cls.body]

    @classmethod
    def tearDownClass(cls) -> None:
        cls.tmp.cleanup()

    def paragraphs(self, style: str) -> list[str]:
        return [p.text for p in self.doc.paragraphs if p.style.name == style]

    def test_stats_line(self) -> None:
        self.assertEqual(self.code, 0)
        self.assertEqual(
            {k: self.stats[k] for k in ("pages", "headings", "tables", "footnotes", "lists", "header", "footer")},
            {"pages": 3, "headings": 6, "tables": 1, "footnotes": 2, "lists": 2, "header": True, "footer": True},
        )
        self.assertEqual(self.stats["warnings"], [])

    def test_headings(self) -> None:
        self.assertEqual(
            self.paragraphs("Heading 1"),
            ["Synthèse du stage en entreprise", "1. Introduction", "2. Déroulement du stage", "3. Conclusion"],
        )
        self.assertEqual(self.paragraphs("Heading 2"), ["2.1. Méthode", "2.2. Résultats"])
        for p in self.doc.paragraphs:
            if p.style.name.startswith("Heading"):
                self.assertTrue(p.paragraph_format.keep_with_next, p.text)

    def test_running_header_and_footer_out_of_body(self) -> None:
        for text in self.texts:
            self.assertNotEqual(text.strip(), "Rapport de stage")
            self.assertIsNone(re.search(r"Page \d+ / \d+", text), text)
        section = self.doc.sections[0]
        self.assertEqual(section.header.paragraphs[0].text, "Rapport de stage")
        footer = self.parts["word/footer1.xml"]
        self.assertIn('w:instr=" PAGE "', footer)
        self.assertIn("Page ", footer)

    def test_real_footnotes(self) -> None:
        notes = self.parts.get("word/footnotes.xml", "")
        self.assertIn("45 salariés", notes)
        self.assertIn("formation interne", notes)
        self.assertEqual(len(re.findall(r'<w:footnote w:id="[12]"', notes)), 2)
        self.assertEqual(len(re.findall(r"<w:footnoteReference ", self.parts["word/document.xml"])), 2)
        rels = self.parts["word/_rels/document.xml.rels"]
        self.assertIn("relationships/footnotes", rels)
        for text in self.texts:
            self.assertNotIn("45 salariés", text)
            self.assertNotIn("formation interne", text)
        # The call follows its word, the typed « 1 » is gone.
        intro = next(t for t in self.texts if "service qualité" in t and "PME" in t)
        self.assertIn("au service qualité d'un groupe", intro)

    def test_one_table_with_all_rows(self) -> None:
        self.assertEqual(len(self.doc.tables), 1)
        rows = [[c.text for c in row.cells] for row in self.doc.tables[0].rows]
        self.assertEqual(rows[0], ["Semaine", "Tâche principale", "Heures"])
        self.assertEqual(len(rows), 26)  # header + 24 weeks + total
        self.assertEqual([r[0] for r in rows[1:25]], [f"Semaine {i}" for i in range(1, 25)])
        self.assertEqual(rows[-1], ["Total", "24 semaines", "782"])
        self.assertEqual(sum(r == rows[0] for r in rows), 1)

    def test_lists(self) -> None:
        bullets, numbers = self.paragraphs("List Bullet"), self.paragraphs("List Number")
        self.assertEqual(bullets[0], "observation des postes de travail ;")
        self.assertEqual(len(bullets), 3)
        self.assertEqual(numbers, [
            "généraliser les fiches simplifiées à tous les ateliers ;",
            "former un référent qualité par équipe ;",
            "mesurer chaque mois le taux de non-conformité.",
        ])
        for p in self.doc.paragraphs:
            if not p.style.name.startswith("Heading"):
                self.assertNotRegex(p.text, r"^\s*(•|\d+\.\s)", p.text)

    def test_paragraph_across_page_break_is_joined(self) -> None:
        self.assertTrue(any("relevées par le client principal au cours de l'année précédente." in t for t in self.texts))
        self.assertFalse(any(t.startswith("de l'année précédente") for t in self.texts))
        self.assertTrue(any("service qualité et de mener un projet" in t and t.endswith("disponibilité.") for t in self.texts))

    def body_paragraph(self, start: str):
        return next(p for p in self.doc.paragraphs if p.text.startswith(start))

    def test_body_alignment_follows_the_document(self) -> None:
        for start in ("Ce stage m'a permis", "Les missions d'associent", "Ce rapport présente"):
            self.assertEqual(self.body_paragraph(start).alignment, WD_ALIGN_PARAGRAPH.JUSTIFY, start)
        for p in self.doc.paragraphs:
            if p.style.name == "Normal" and p.text.strip():
                self.assertNotEqual(p.alignment, WD_ALIGN_PARAGRAPH.CENTER, p.text)

    def test_body_and_list_indents(self) -> None:
        body = self.body_paragraph("Ce rapport présente").paragraph_format.left_indent or 0
        self.assertEqual(self.body_paragraph("Ce stage m'a permis").paragraph_format.left_indent or 0, body)
        for p in self.doc.paragraphs:
            if p.style.name in ("List Bullet", "List Number"):
                fmt = p.paragraph_format
                self.assertGreater(fmt.left_indent, body, p.text)
                self.assertLess(fmt.first_line_indent, 0, p.text)  # marker hangs left of the text
                self.assertGreater(fmt.left_indent + fmt.first_line_indent, body, p.text)  # marker right of body text

    def test_lines_keep_their_spaces(self) -> None:
        self.assertTrue(any("sur la mise à jour des procédures" in t for t in self.texts))

    def test_bold_italic_highlight(self) -> None:
        runs = [r for p in self.doc.paragraphs for r in p.runs]
        self.assertTrue(any(r.bold and "jour des procédures" in r.text for r in runs))
        self.assertTrue(any(r.italic and "ambitieux mais réalistes" in r.text for r in runs))
        self.assertTrue(any(r.font.highlight_color is not None and "plupart" in r.text for r in runs))

    def test_single_section(self) -> None:
        self.assertEqual(len(self.doc.sections), 1)
        self.assertFalse([p for p in self.body if p.find(f"{W}pPr/{W}sectPr") is not None])

    def test_fonts_are_installed_ones(self) -> None:
        for name, xml in self.parts.items():
            if not name.startswith("word/") or "fontTable" in name:
                continue
            for tag in re.findall(r"<w:rFonts [^>]*>", xml):
                for font in re.findall(r'w:(?:ascii|hAnsi|cs|eastAsia)="([^"]+)"', tag):
                    self.assertIn(font, INSTALLED, name)

    def test_typos_left_for_the_corrector(self) -> None:
        joined = "\n".join(self.texts)
        self.assertIn("Les missions d'associent", joined)
        self.assertIn("les élève de la promotion", joined)


class GluedHeading(unittest.TestCase):
    def test_heading_split_from_its_paragraph(self) -> None:
        sys.path.insert(0, str(HERE))
        import pdftool

        doc = Document()
        doc.add_paragraph("2.1. Méthode La démarche suivie comprenait plusieurs étapes.")
        warnings: list[str] = []
        self.assertEqual(pdftool.apply_headings(doc, [("2.1. Méthode", 2)], warnings), 1)
        self.assertEqual([(p.style.name, p.text) for p in doc.paragraphs], [
            ("Heading 2", "2.1. Méthode"),
            ("Normal", "La démarche suivie comprenait plusieurs étapes."),
        ])
        self.assertTrue(doc.paragraphs[0].paragraph_format.keep_with_next)


class Errors(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def expect_error(self, pdf: Path, words: str) -> None:
        code, out = run("to-docx", str(pdf), str(self.dir / "out.docx"))
        self.assertEqual(code, 2)
        self.assertIn(words, out["error"])

    def test_password(self) -> None:
        doc = pymupdf.open(FIXTURE)
        path = self.dir / "locked.pdf"
        doc.save(path, encryption=pymupdf.PDF_ENCRYPT_AES_256, owner_pw="o", user_pw="secret")
        self.expect_error(path, "mot de passe")

    def test_scan(self) -> None:
        doc = pymupdf.open()
        page = doc.new_page()
        page.draw_rect(pymupdf.Rect(50, 50, 300, 300), fill=(0.5, 0.5, 0.5))
        path = self.dir / "scan.pdf"
        doc.save(path)
        self.expect_error(path, "scan")

    def test_unreadable(self) -> None:
        path = self.dir / "broken.pdf"
        path.write_bytes(b"%PDF-1.7\nthis is not a pdf at all")
        self.expect_error(path, "illisible")


def text_pdf(path: Path, lines: list[tuple[float, float, str]], embed: bool = True) -> None:
    """A one-page PDF with text at given positions, with an embedded font unless told otherwise."""
    doc = pymupdf.open()
    page = doc.new_page()
    name = "helv"
    if embed:
        page.insert_font(fontname="emb", fontbuffer=pymupdf.Font("helv").buffer)
        name = "emb"
    for x, y, text in lines:
        page.insert_text((x, y), text, fontname=name, fontsize=11)
    doc.save(path)


def plain_docx(path: Path, paragraphs: list[str]) -> None:
    doc = Document()
    for text in paragraphs:
        doc.add_paragraph(text)
    doc.save(str(path))


class Check(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp = tempfile.TemporaryDirectory()
        cls.dir = Path(cls.tmp.name)
        cls.docx = cls.dir / "rapport.docx"
        code, _ = run("to-docx", str(FIXTURE), str(cls.docx))
        assert code == 0

    @classmethod
    def tearDownClass(cls) -> None:
        cls.tmp.cleanup()

    def test_fixture_passes_against_its_docx(self) -> None:
        code, out = run("check", str(FIXTURE), str(self.docx))
        self.assertEqual(code, 0)
        self.assertEqual(out, {"ok": True, "problems": []})

    def test_missing_text(self) -> None:
        doc = Document(str(self.docx))
        doc.add_paragraph("Ce paragraphe ajouté ne figure nulle part dans le rapport exporté par LibreOffice.")
        path = self.dir / "more.docx"
        doc.save(str(path))
        code, out = run("check", str(FIXTURE), str(path))
        self.assertEqual(code, 0)
        self.assertFalse(out["ok"])
        self.assertTrue(any("Paragraphe absent" in p for p in out["problems"]), out)

    def test_missing_footnote(self) -> None:
        path = self.dir / "three-notes.docx"
        with zipfile.ZipFile(self.docx) as src, zipfile.ZipFile(path, "w") as dst:
            for item in src.infolist():
                data = src.read(item.filename)
                if item.filename == "word/footnotes.xml":
                    extra = '<w:footnote w:id="3"><w:p><w:r><w:t>Semaine Total</w:t></w:r></w:p></w:footnote></w:footnotes>'
                    data = data.decode("utf-8").replace("</w:footnotes>", extra).encode("utf-8")
                dst.writestr(item, data)
        code, out = run("check", str(FIXTURE), str(path))
        self.assertFalse(out["ok"])
        self.assertTrue(any("Notes de bas de page" in p for p in out["problems"]), out)

    def test_replacement_character(self) -> None:
        pdf, docx = self.dir / "fffd.pdf", self.dir / "fffd.docx"
        text_pdf(pdf, [(72, 100, "Bonjour � tout le monde")])
        plain_docx(docx, ["Bonjour tout le monde"])
        code, out = run("check", str(pdf), str(docx))
        self.assertEqual(code, 0)
        self.assertFalse(out["ok"])
        self.assertTrue(any("impossible" in p for p in out["problems"]), out)

    def test_font_not_embedded(self) -> None:
        pdf, docx = self.dir / "base14.pdf", self.dir / "base14.docx"
        text_pdf(pdf, [(72, 100, "Bonjour tout le monde")], embed=False)
        plain_docx(docx, ["Bonjour tout le monde"])
        _, out = run("check", str(pdf), str(docx))
        self.assertTrue(any("non incorporée" in p for p in out["problems"]), out)

    def test_overlapping_lines(self) -> None:
        pdf, docx = self.dir / "overlap.pdf", self.dir / "overlap.docx"
        text_pdf(pdf, [(72, 100, "Première ligne de texte"), (74, 102, "Seconde ligne posée dessus")])
        plain_docx(docx, ["Première ligne de texte", "Seconde ligne posée dessus"])
        _, out = run("check", str(pdf), str(docx))
        self.assertTrue(any("superposé" in p for p in out["problems"]), out)

    def test_unreadable_files(self) -> None:
        code, out = run("check", str(self.dir / "absent.pdf"), str(self.docx))
        self.assertEqual(code, 2)
        self.assertIn("error", out)
        code, out = run("check", str(FIXTURE), str(self.dir / "absent.docx"))
        self.assertEqual(code, 2)


if __name__ == "__main__":
    unittest.main()
