"""Generate test/fixtures/rapport.pdf, the PDF the pipeline tests run on.

The file imitates what people really upload: a 4-page French internship report
exported from a word processor. Every trap the repair step must handle is in it:
running header and page-numbered footer, numbered and unnumbered headings, two
footnotes at page bottom, a table split across a page break (header row repeated
on the continuation, « Total » row at the end), typed « • » and « 1. » lists, a
paragraph cut by a page break, bold/italic/highlight, and a few French typos for
the Node side to fix.

Run: python make_fixture.py [out.pdf]   (deterministic: same bytes every run)
"""

from __future__ import annotations

import io
import sys
from pathlib import Path

import pymupdf

PAGE = pymupdf.paper_rect("a4")
BODY = pymupdf.Rect(70, 80, PAGE.width - 70, PAGE.height - 110)
HEADER_Y = 45
FOOTER_Y = PAGE.height - 40
NOTE_Y = PAGE.height - 85  # footnotes sit between the body and the footer
OUT = Path(__file__).resolve().parent.parent / "test" / "fixtures" / "rapport.pdf"

CSS = """
body { font-family: sans-serif; font-size: 11pt; line-height: 1.35; }
h1 { font-size: 17pt; font-weight: bold; margin: 0 0 10pt 0; }
h2 { font-size: 14pt; font-weight: bold; margin: 12pt 0 6pt 0; }
h3 { font-size: 12pt; font-weight: bold; margin: 10pt 0 6pt 0; }
p { margin: 0 0 7pt 0; text-align: justify; }
p.item { margin: 0 0 3pt 18pt; text-align: left; }
.hl { background-color: #ffff00; }
table { border-collapse: collapse; width: 100%; margin: 6pt 0 0 0; }
td, th { border: 1px solid #000; padding: 2pt 4pt; font-size: 10pt; text-align: left; }
th { font-weight: bold; }
"""

NOTES = [
    ("rattachée au service qualité", "1 L'entreprise compte 45 salariés répartis sur deux sites en Bretagne."),
    ("un tableau de suivi", "2 Les heures comprennent les réunions d'équipe et la formation interne."),
]

TASKS = [
    "Accueil et découverte", "Lecture des procédures", "Visite des ateliers", "Formation sécurité",
    "Audit des postes", "Relevé des écarts", "Entretiens opérateurs", "Synthèse des entretiens",
    "Analyse des causes", "Plan d'action", "Rédaction des fiches", "Validation des fiches",
    "Tests sur le terrain", "Correction des fiches", "Formation des équipes", "Suivi des indicateurs",
    "Audit de contrôle", "Mise à jour du tableau", "Présentation au comité", "Ajustements",
    "Documentation finale", "Archivage", "Bilan avec le tuteur", "Soutenance",
]
HOURS = [35, 35, 32, 35, 35, 30, 35, 35, 28, 35, 35, 35, 32, 35, 35, 35, 30, 35, 35, 35, 35, 21, 35, 14]

INTRO = """
<h1>Synthèse du stage en entreprise</h1>
<h2>1. Introduction</h2>
<p>Ce rapport présente le stage de dix semaines que j'ai effectué chez Armor Qualité, une PME
rattachée au service qualité<sup>1</sup> d'un groupe industriel. Le stage portait sur la
<b>mise à jour des procédures</b> de contrôle et sur la formation des opérateurs. Les objectifs
fixés au départ étaient <i>ambitieux mais réalistes</i>, et ils ont été atteints pour
<span class="hl">la plupart des postes audités</span>.</p>
<p>Les missions d'associent autour de trois axes : comprendre l'existant, proposer des
améliorations et accompagner leur mise en place auprès des équipes de production.</p>
<p>L'atelier principal regroupe quatre lignes de fabrication qui travaillent en deux équipes.
Chaque ligne dispose de son propre poste de contrôle, mais les consignes affichées dataient
pour la plupart de plusieurs années et ne correspondaient plus aux machines installées. Les
opérateurs avaient donc pris l'habitude de se transmettre oralement les bonnes pratiques, ce
qui fonctionnait tant que les équipes restaient stables, mais posait problème à chaque arrivée
d'intérimaire ou de nouvel embauché.</p>
<h2>2. Déroulement du stage</h2>
<h3>2.1. Méthode</h3>
<p>La démarche suivie comprenait plusieurs étapes :</p>
<p class="item">• observation des postes de travail ;</p>
<p class="item">• entretiens avec les opérateurs et les chefs d'équipe ;</p>
<p class="item">• rédaction de fiches de contrôle simplifiées.</p>
<p>Chaque étape a donné lieu à un court compte rendu validé par mon tuteur. Les entretiens ont
été menés sur le temps de travail, en petits groupes, pour que chacun puisse s'exprimer sans
pression hiérarchique. Les opérateurs les plus anciens ont souvent apporté des remarques très
concrètes sur les outils, tandis que les plus jeunes insistaient sur la clarté des consignes
écrites et sur la place de l'affichage au poste. Ces deux points de vue se complétaient
bien et ont guidé la rédaction des premières versions des fiches, relues ensuite en réunion
d'équipe avant chaque essai.</p>
<p>Au fil des semaines, la méthode a évolué pour tenir compte des contraintes de production.
Les observations ont d'abord été faites en continu sur une journée entière, puis réparties en
créneaux courts afin de ne pas gêner les équipes pendant les pics d'activité. Ce changement a
permis de recueillir davantage de situations différentes et de comparer les pratiques entre
les équipes du matin et celles de l'après-midi, ce qui a révélé des écarts importants dans la
façon de remplir les fiches de contrôle et dans le temps consacré à chaque vérification, écarts
que personne n'avait mesurés jusque-là et qui expliquaient une partie des non-conformités
relevées par le client principal au cours de l'année précédente.</p>
<h3>2.2. Résultats</h3>
<p>Les nouvelles fiches ont été testées pendant trois semaines sur deux lignes pilotes avant
d'être étendues au reste de l'atelier. Le temps moyen de contrôle par pièce a baissé d'environ
un quart, et les opérateurs disent trouver plus facilement l'information dont ils ont besoin.
Les chefs d'équipe ont demandé que le même format soit utilisé pour les consignes de sécurité,
ce qui montre que la démarche a été bien reçue au-delà du seul service qualité.</p>
<p>Le nombre de non-conformités signalées par le client principal est passé de douze à quatre
sur la période observée. Ce chiffre reste à confirmer sur une année complète, car la production
varie fortement selon les saisons et certaines références ne sont fabriquées qu'en hiver.</p>
<p>Les heures passées sur chaque tâche ont été consignées dans un tableau de suivi<sup>2</sup>
que les élève de la promotion suivante pourront réutiliser.</p>
"""

OUTRO = """
<p>Pour la suite, trois actions ont été proposées au comité de direction :</p>
<p class="item">1. généraliser les fiches simplifiées à tous les ateliers ;</p>
<p class="item">2. former un référent qualité par équipe ;</p>
<p class="item">3. mesurer chaque mois le taux de non-conformité.</p>
<h2>3. Conclusion</h2>
<p>Ce stage m'a permis de découvrir le fonctionnement concret d'un service qualité et de mener
un projet du diagnostic jusqu'à la formation des équipes. Je remercie mon tuteur et l'ensemble
des opérateurs pour leur accueil et leur disponibilité.</p>
"""


def table_html(rows: range, total: bool) -> str:
    """One bordered table; the header row is repeated on each part, as word processors do."""
    head = "<tr><th>Semaine</th><th>Tâche principale</th><th>Heures</th></tr>"
    body = "".join(f"<tr><td>Semaine {i + 1}</td><td>{TASKS[i]}</td><td>{HOURS[i]}</td></tr>" for i in rows)
    if total:
        body += f"<tr><td><b>Total</b></td><td>{len(TASKS)} semaines</td><td><b>{sum(HOURS)}</b></td></tr>"
    return f"<table>{head}{body}</table>"


def lay_out(html: str, doc: pymupdf.Document | None) -> tuple[pymupdf.Document, int]:
    """Flow html from a fresh page; returns the document and how many pages it used."""
    story = pymupdf.Story(html=html, user_css=CSS)
    buf = io.BytesIO()
    writer = pymupdf.DocumentWriter(buf)
    more, pages = 1, 0
    while more:
        device = writer.begin_page(PAGE)
        more, _ = story.place(BODY)
        story.draw(device)
        writer.end_page()
        pages += 1
    writer.close()
    part = pymupdf.open("pdf", buf.getvalue())
    if doc is None:
        return part, pages
    doc.insert_pdf(part)
    return doc, pages


def split_point() -> int:
    """Largest number of table rows that still ends on the intro's last page, so the table breaks there."""
    for n in range(len(TASKS), 0, -1):
        doc, pages = lay_out(INTRO + table_html(range(n), False), None)
        last = doc[pages - 1].get_text()
        if f"Semaine {n}\n" in last and "Semaine\n" in last:
            return n
    raise RuntimeError("the table does not fit on the page")


def decorate(doc: pymupdf.Document) -> None:
    """Running header, page-numbered footer and footnotes, drawn like a word processor would."""
    font = pymupdf.Font("helv")
    total = len(doc)
    for number, page in enumerate(doc, start=1):
        page.insert_font(fontname="fxhelv", fontbuffer=font.buffer)
        page.insert_text((70, HEADER_Y), "Rapport de stage", fontname="fxhelv", fontsize=9)
        page.draw_line((70, HEADER_Y + 6), (PAGE.width - 70, HEADER_Y + 6), width=0.5)
        label = f"Page {number} / {total}"
        page.insert_text((PAGE.width - 70 - font.text_length(label, 9), FOOTER_Y), label, fontname="fxhelv", fontsize=9)
        text = page.get_text()
        notes = [note for anchor, note in NOTES if anchor in " ".join(text.split())]
        if notes:
            page.draw_line((70, NOTE_Y - 12), (200, NOTE_Y - 12), width=0.5)
        for i, note in enumerate(notes):
            page.insert_text((70, NOTE_Y + i * 12), note, fontname="fxhelv", fontsize=8)


def build() -> bytes:
    """Lay out the report and return the PDF bytes."""
    n = split_point()
    doc, _ = lay_out(INTRO + table_html(range(n), False), None)
    doc, _ = lay_out(table_html(range(n, len(TASKS)), True) + OUTRO, doc)
    decorate(doc)
    doc.set_metadata({"title": "Rapport de stage", "producer": "make_fixture.py", "creator": "make_fixture.py"})
    return doc.tobytes(garbage=4, deflate=True, no_new_id=True)


def main() -> None:
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else OUT
    out.write_bytes(build())
    print(out)


if __name__ == "__main__":
    main()
