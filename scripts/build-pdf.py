"""Renders reports/project-explanation/*.md to a PDF with cover, table of contents, page numbers, tables, images and code."""
import re
import sys
from pathlib import Path

from PIL import Image as PILImage
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import (BaseDocTemplate, Frame, Image, KeepTogether, PageBreak, PageTemplate, Paragraph, Preformatted, Spacer, Table,
                                TableStyle)
from reportlab.platypus.tableofcontents import TableOfContents

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "reports/project-explanation/RouteSphere_Complete_Project_Explanation.md"
OUT = ROOT / "reports/project-explanation/RouteSphere_Complete_Project_Explanation.pdf"
W, H = A4
CW = W - 40 * mm

ss = getSampleStyleSheet()
BODY = ParagraphStyle("b", parent=ss["BodyText"], fontName="Helvetica", fontSize=9.6, leading=13.4, spaceAfter=5)
H1 = ParagraphStyle("h1", parent=ss["Heading1"], fontName="Helvetica-Bold", fontSize=16, leading=20, textColor=colors.HexColor("#1e3a8a"), spaceBefore=10, spaceAfter=8, keepWithNext=1)
H2 = ParagraphStyle("h2", parent=ss["Heading2"], fontName="Helvetica-Bold", fontSize=12, textColor=colors.HexColor("#1e40af"), spaceBefore=8, spaceAfter=4, keepWithNext=1)
BUL = ParagraphStyle("bu", parent=BODY, leftIndent=14, bulletIndent=4, spaceAfter=2)
CELL = ParagraphStyle("c", parent=BODY, fontSize=8.2, leading=10.4, spaceAfter=0)
CELLH = ParagraphStyle("ch", parent=CELL, fontName="Helvetica-Bold", textColor=colors.white)
CAP = ParagraphStyle("cap", parent=BODY, fontSize=8, textColor=colors.HexColor("#475569"), alignment=TA_CENTER)
CODE = ParagraphStyle("code", fontName="Courier", fontSize=7.6, leading=9.4, backColor=colors.HexColor("#f1f5f9"), borderPadding=4)


def inline(t):
    t = t.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    t = re.sub(r"`([^`]+)`", r'<font face="Courier" size="8.6" color="#9a3412">\1</font>', t)
    t = re.sub(r"\*\*([^*]+)\*\*", r"<b>\1</b>", t)
    t = re.sub(r"(?<!\*)\*([^*]+)\*(?!\*)", r"<i>\1</i>", t)
    return t


class Doc(BaseDocTemplate):
    def __init__(self, *a, **k):
        super().__init__(*a, **k)
        fr = Frame(20 * mm, 20 * mm, CW, H - 40 * mm, id="f")
        self.addPageTemplates([PageTemplate(id="cover", frames=[fr], onPage=lambda c, d: None), PageTemplate(id="main", frames=[fr], onPage=self.deco)])

    def deco(self, c, d):
        c.saveState()
        c.setFont("Helvetica", 8)
        c.setFillColor(colors.HexColor("#64748b"))
        c.drawString(20 * mm, H - 12 * mm, "RouteSphere — Complete Project Explanation (Project 10)")
        c.drawRightString(W - 20 * mm, H - 12 * mm, "Synthetic data · simulated GPS")
        c.setStrokeColor(colors.HexColor("#cbd5e1"))
        c.line(20 * mm, H - 14 * mm, W - 20 * mm, H - 14 * mm)
        c.line(20 * mm, 15 * mm, W - 20 * mm, 15 * mm)
        c.drawString(20 * mm, 10 * mm, "Status labels: verified / mocked / written-not-run / not done — see section 52")
        c.drawRightString(W - 20 * mm, 10 * mm, f"Page {d.page}")
        c.restoreState()

    def afterFlowable(self, f):
        if isinstance(f, Paragraph) and f.style.name == "h1":
            t = f.getPlainText()
            key = f"h{self.seq.nextf('toc')}"
            self.canv.bookmarkPage(key)
            self.notify("TOCEntry", (0, t, self.page, key))


def img(path, cap):
    p = ROOT / path
    if not p.exists():
        return [Paragraph(f"<i>[image missing: {path}]</i>", CAP)]
    iw, ih = PILImage.open(p).size
    w = min(CW, iw * 0.264583 * mm / 0.264583 / 3.78)  # px→mm approx; then clamp
    w = CW if iw > 600 else CW * 0.62
    h = w * ih / iw
    maxh = H - 70 * mm
    if h > maxh:
        w, h = w * maxh / h, maxh
    return [KeepTogether([Image(str(p), width=w, height=h), Paragraph(cap, CAP), Spacer(1, 6)])]


def table(rows):
    cells = [[Paragraph(inline(c.strip()), CELLH if i == 0 else CELL) for c in r] for i, r in enumerate(rows)]
    n = max(len(r) for r in cells)
    cells = [r + [Paragraph("", CELL)] * (n - len(r)) for r in cells]
    # width heuristic by max text length per column
    lens = [max(len(re.sub(r"<[^>]+>", "", p.text)) if hasattr(p, "text") else 1 for p in col) for col in zip(*cells)]
    tot = sum(min(max(l, 6), 60) for l in lens)
    cw = [CW * min(max(l, 6), 60) / tot for l in lens]
    t = Table(cells, colWidths=cw, repeatRows=1)
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1e3a8a")), ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#cbd5e1")),
                           ("VALIGN", (0, 0), (-1, -1), "TOP"), ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f8fafc")]),
                           ("LEFTPADDING", (0, 0), (-1, -1), 4), ("RIGHTPADDING", (0, 0), (-1, -1), 4), ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3)]))
    return [t, Spacer(1, 8)]


def build():
    lines = SRC.read_text(encoding="utf8").splitlines()
    story = []
    cover = ParagraphStyle("cv", fontName="Helvetica-Bold", fontSize=34, leading=40, textColor=colors.HexColor("#1e3a8a"))
    story += [Spacer(1, 50 * mm), Paragraph("RouteSphere", cover), Spacer(1, 6),
              Paragraph("Fleet, Shipment, Dispatch &amp; Real-Time Delivery Tracking Platform", ParagraphStyle("s", fontName="Helvetica", fontSize=15, leading=20, textColor=colors.HexColor("#334155"))), Spacer(1, 10),
              Paragraph("Project 10 — Complete Project Explanation", ParagraphStyle("s2", fontName="Helvetica-Bold", fontSize=13, textColor=colors.HexColor("#0f172a"))), Spacer(1, 30 * mm)]
    story += [Image(str(ROOT / "docs/architecture/architecture.png"), width=CW, height=CW * 885 / 1980 if False else CW * 0.46)]
    story += [Spacer(1, 12 * mm), Paragraph("Next.js · Express · FastAPI · PostgreSQL · Playwright", CAP),
              Paragraph("All data is synthetic. GPS is simulated. Maps, email and shipping labels are mock integrations.", CAP), Paragraph("Generated from the repository; see reports/project-explanation/*.md for the editable source.", CAP)]
    story += [PageBreak()]
    from reportlab.platypus import NextPageTemplate
    story.insert(0, NextPageTemplate("main"))
    story[0:0] = []
    toc = TableOfContents()
    toc.levelStyles = [ParagraphStyle("t1", fontName="Helvetica", fontSize=9.5, leading=13, leftIndent=6, firstLineIndent=-6)]
    TOCH = ParagraphStyle("toch", parent=H1)
    story += [Paragraph("Table of contents", TOCH), toc, PageBreak()]

    i = 0
    para = []

    def flush():
        nonlocal para
        if para:
            story.append(Paragraph(inline(" ".join(para)), BODY))
            para = []

    while i < len(lines):
        ln = lines[i]
        if ln.startswith("# "):
            flush(); story.append(Paragraph(inline(ln[2:]), H1))
        elif ln.startswith("## "):
            flush(); story.append(Paragraph(inline(ln[3:]), H2))
        elif ln.startswith("```"):
            flush(); j = i + 1; code = []
            while j < len(lines) and not lines[j].startswith("```"):
                code.append(lines[j]); j += 1
            story += [Preformatted("\n".join(code), CODE), Spacer(1, 6)]; i = j
        elif ln.startswith("|"):
            flush(); rows = []
            while i < len(lines) and lines[i].startswith("|"):
                if not re.match(r"^\|[\s\-:|]+\|$", lines[i]):
                    rows.append(lines[i].strip().strip("|").split("|"))
                i += 1
            story += table(rows); continue
        elif re.match(r"^!\[(.*)\]\((.*)\)$", ln):
            flush(); m = re.match(r"^!\[(.*)\]\((.*)\)$", ln); story += img(m.group(2), m.group(1))
        elif ln.startswith("- "):
            flush(); story.append(Paragraph(inline(ln[2:]), BUL, bulletText="•"))
        elif re.match(r"^\d+\. ", ln):
            flush(); story.append(Paragraph(inline(re.sub(r"^\d+\. ", "", ln)), BUL, bulletText=ln.split(".")[0] + "."))
        elif not ln.strip():
            flush()
        else:
            para.append(ln.strip())
        i += 1
    flush()
    doc = Doc(str(OUT), pagesize=A4, title="RouteSphere — Complete Project Explanation", author="RouteSphere project", subject="Project 10 assessment")
    doc.multiBuild(story)
    print("PDF written:", OUT, f"{OUT.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    sys.exit(build())
