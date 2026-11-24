"""Book structure outline: a zero-model TOC draft for the TOC tab.

Sources, in priority order (both exact, no LLM/vision involved):
  1. Embedded PDF bookmarks (PyMuPDF get_toc).
  2. TOC pages located in the first ~20 pages, parsed from the text layer.

The draft is generated lazily on first read (ensure_structure) and stored as
one JSON row in book_structure. The former detect/edit/confirm pipeline that
wrote TOC entries into the graph as CHAPTER nodes was removed: chapter nodes
had no edges and no downstream consumer.
"""
import json
import logging
import re

import pymupdf as fitz

from database import get_db
import page_service as ps

log = logging.getLogger("axiograph.structure")

MAX_TOC_SCAN_PAGES = 20

TOC_ANCHOR_RE = re.compile(r"^\s*(目\s*录|目\s*次|contents|table of contents)\s*$", re.I)
_NUM_ONLY_RE = re.compile(r"^\d{1,4}$")
_DOTTED_NO_RE = re.compile(r"^\d{1,3}(?:\.\d{1,2}){1,2}$")
_LEAD_NO_SP_RE = re.compile(r"^(\d{1,3}(?:\.\d{1,2}){0,2})\s+(.*\S)")
_LEAD_NO_GLUE_RE = re.compile(r"^(\d{1,3}(?:\.\d{1,2}){1,2})([^\d.\s].*)$")
_TAIL_PAGE_RE = re.compile(r"^(.*\S)\s+(\d{1,4})$")
_DOTS_RE = re.compile(r"(?:\.\s*){3,}|[.·…]{4,}")

_JUNK_TITLE = re.compile(
    r"\.(dvi|tex|pdf|docx?)$|^unsaved|^untitled|^document$|^unknown$|^\d+$",
    re.I,
)


def _strip_dots(s: str) -> str:
    s = _DOTS_RE.sub(" ", s)
    return s.strip(" .·…").strip()


def _page_toc_text(page) -> str:
    """Text of a TOC page with two-column layouts re-sequenced: plain text
    mode merges left/right columns line by line, scrambling the entry
    stream. Line bboxes are regrouped into columns by x."""
    try:
        d = page.get_text("dict")
        mid = page.rect.width / 2
        left, right = [], []
        for b in d.get("blocks", []):
            for l in b.get("lines", []):
                text = "".join(s["text"] for s in l.get("spans", [])).strip()
                if not text:
                    continue
                (left if l["bbox"][0] < mid - 15 else right).append((l["bbox"][1], text))
        dot_re = re.compile(r"(?:\.\s*){3,}|[.\u00b7\u2026]{4,}")
        left_dots = sum(1 for _, t in left if dot_re.search(t))
        right_dots = sum(1 for _, t in right if dot_re.search(t))
        # A right-aligned page-number column is NOT a second column: regroup
        # only when both sides carry their own dot-leader entries.
        if left_dots >= 2 and right_dots >= 2:
            left.sort(key=lambda t: t[0])
            right.sort(key=lambda t: t[0])
            return "\n".join(t for _, t in left) + "\n" + "\n".join(t for _, t in right)
    except Exception:
        pass
    return page.get_text("text") or ""


def _local_toc_items(text: str, max_ch: int = 0) -> tuple[list[dict], int]:
    """Parse a text-layer TOC page WITHOUT any model.

    LaTeX-style TOCs come out of the text layer as a token stream — entry
    number line, title line(s), dot-leader line, page-number line (or the
    whole entry on one line) — which a small state machine reassembles.
    `max_ch` carries the highest plausible chapter number across multi-page
    TOCs and is returned updated. Returns ([], max_ch) when the page does
    not parse as a TOC (fewer than 5 entries) so callers can fall back.
    """
    lines = [l.strip() for l in (text or "").splitlines()]
    start = next((i for i, l in enumerate(lines) if TOC_ANCHOR_RE.match(l)), -1)
    tokens = lines[start + 1:] if start >= 0 else lines
    if start < 0:
        # No "目录" heading: only treat the page as a TOC when dot leaders and
        # bare page numbers are abundant (multi-page TOC continuations).
        dots = sum(1 for l in tokens if _DOTS_RE.search(l))
        nums = sum(1 for l in tokens if _NUM_ONLY_RE.match(l))
        tail_nums = sum(1 for l in tokens
                        if not _NUM_ONLY_RE.match(l) and _TAIL_PAGE_RE.match(_strip_dots(l)))
        if dots < 3 or (nums < 5 and tail_nums < 5):
            return [], max_ch

    entries: list[dict] = []
    cur_no, cur_title = "", []
    # max_ch (parameter) = highest plausible chapter number seen so far;
    # it guards "60 阶的单群" / "238" style junk and carries across pages.

    def plausible_no(no: str) -> bool:
        head = int(no.split(".")[0])
        if head > 200:
            return False
        return head <= max_ch + 1

    prev_page = 0

    def finish(page_no: int | None):
        nonlocal cur_no, cur_title, prev_page
        title = _strip_dots(" ".join(t for t in cur_title if t))
        # TOC page numbers are monotonically increasing; a wild backwards
        # jump marks a stray line caught by the state machine.
        if title and page_no and page_no <= 5000 and page_no >= prev_page * 0.5:
            level = min(3, cur_no.count(".") + 1) if cur_no else 1
            entries.append({"level": level, "no": cur_no or None, "title": title,
                            "book_page": page_no, "pdf_page": None})
            if page_no > prev_page:
                prev_page = page_no
        cur_no, cur_title = "", []

    for raw in tokens:
        line = _strip_dots(raw.strip())
        if not line:
            continue
        if _NUM_ONLY_RE.match(line):               # bare integer (incl. dots+number lines)
            if cur_no and cur_title:
                finish(int(line))                  # page number completes it
            elif not cur_no and plausible_no(line):
                max_ch = max(max_ch, int(line))
                cur_no = line                      # bare chapter number
            continue                               # stray number: page junk
        if _DOTTED_NO_RE.match(line) and plausible_no(line):
            finish(None)                           # "1.1" / "2.7.4" alone
            max_ch = max(max_ch, int(line.split(".")[0]))
            cur_no, cur_title = line, []
            continue
        clean = line
        tail_page = None
        pm = _TAIL_PAGE_RE.match(clean)
        if pm and (len(pm.group(2)) <= 3 or int(pm.group(2)) <= 500):
            tail_page = int(pm.group(2))
            clean = _strip_dots(pm.group(1))
            if not clean:
                continue
        m = _LEAD_NO_SP_RE.match(clean) or _LEAD_NO_GLUE_RE.match(clean)
        if m and plausible_no(m.group(1)):
            finish(None)                           # unfinished entry: drop
            cur_no, cur_title = m.group(1), [m.group(2)]
            max_ch = max(max_ch, int(m.group(1).split(".")[0]))
        elif cur_no:
            cur_title.append(clean)
        elif tail_page is None:
            continue                               # prose outside entries
        else:
            cur_title.append(clean)                # unnumbered entry title
        if tail_page is not None:
            finish(tail_page)                      # entry closed on same line
    finish(None)
    return (entries if len(entries) >= 5 else []), max_ch


def _cover_meta_from_text(text: str) -> dict:
    """Heuristic cover/flyleaf metadata from the first text page: first
    non-empty line is the title; a short pure-Chinese line among the first
    few lines is the author. Local-only fallback when PDF metadata is empty."""
    out: dict = {}
    for raw in (text or "").splitlines():
        s = raw.strip()
        if not s or TOC_ANCHOR_RE.match(s):
            continue
        if "title" not in out and 2 <= len(s) <= 40 and not s.isdigit():
            out["title"] = s
            continue
        if "author" not in out and re.fullmatch(r"[\u4e00-\u9fff·]{2,6}", s):
            out["author"] = s
        if len(out) == 2:
            break
    return out


def _clean_meta_title(raw: str | None) -> str | None:
    title = (raw or "").strip()
    if not title or _JUNK_TITLE.search(title):
        return None
    return title


def get_structure(book_id: str) -> dict | None:
    conn = get_db()
    row = conn.execute(
        "SELECT data_json, confirmed, updated_at FROM book_structure WHERE book_id = ?",
        (book_id,),
    ).fetchone()
    conn.close()
    if not row:
        return None
    d = json.loads(row["data_json"])
    d["confirmed"] = bool(row["confirmed"])
    d["updated_at"] = row["updated_at"]
    return d


# Books whose outline could not be derived without a model: probe once per
# process, so the TOC endpoint never rescans a 340-page scanned book.
_structure_probe_failed: set[str] = set()


def ensure_structure(book_id: str) -> dict | None:
    """Create a zero-model structure draft when a book has none.

    Importing a PDF only builds the page index; without this, every newly
    added book opens with an empty TOC tree. PDF bookmarks (or a local
    text-layer TOC) are exact and need no LLM/vision call, so generate the
    draft on first read. Existing rows are never touched.
    """
    if get_structure(book_id) is not None or book_id in _structure_probe_failed:
        return None
    path = ps.pdf_path(book_id)
    if not path.exists():
        return None
    doc = fitz.open(str(path))
    try:
        meta = doc.metadata or {}
        title = _clean_meta_title(meta.get("title"))
        author = (meta.get("author") or "").strip() or None
        toc_raw = doc.get_toc(simple=True)
        if toc_raw:
            items = [
                {"level": max(1, min(3, int(lvl))), "no": None,
                 "title": str(t).replace("\x00", "").strip(),
                 "book_page": None, "pdf_page": int(page)}
                for lvl, t, page in toc_raw
                if str(t).replace("\x00", "").strip()
            ]
            source = "bookmark"
        else:
            items = []
            source = None
            seen_ch = 0
            for start in range(1, min(MAX_TOC_SCAN_PAGES, len(doc)) + 1):
                text = _page_toc_text(doc[start - 1])
                if ps.text_quality(text) < 0.55:
                    continue
                local, seen_ch = _local_toc_items(text, seen_ch)
                if not local:
                    continue
                items.extend(local)
                page_no = start
                while page_no - start < 10 and page_no < len(doc):
                    more, seen_ch = _local_toc_items(
                        _page_toc_text(doc[page_no]), seen_ch)
                    if not more:
                        break
                    items.extend(more)
                    page_no += 1
                if len(items) >= 5:
                    source = "text"
                break
            if not source:
                _structure_probe_failed.add(book_id)
                return None

        if (not title or not author) and len(doc):
            try:
                first_text = doc[0].get_text("text")
            except Exception:
                first_text = ""
            if ps.text_quality(first_text) >= 0.55:
                cover = _cover_meta_from_text(first_text)
                title = title or cover.get("title")
                author = author or cover.get("author")

        data = {
            "title": title, "author": author, "publisher": None,
            "offset": None, "offset_confidence": 0,
            "source": source,
            "toc": [it for it in items if it.get("level", 1) <= 1],
            "toc_full": items,
        }
        save_structure(book_id, data, confirmed=False)
        return data
    finally:
        doc.close()


def save_structure(book_id: str, data: dict, confirmed: bool | None = None) -> None:
    conn = get_db()
    if confirmed is None:
        row = conn.execute(
            "SELECT confirmed FROM book_structure WHERE book_id = ?", (book_id,)
        ).fetchone()
        confirmed = bool(row["confirmed"]) if row else False
    conn.execute(
        """INSERT INTO book_structure (book_id, data_json, confirmed, updated_at)
           VALUES (?, ?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT(book_id) DO UPDATE SET data_json = excluded.data_json,
             confirmed = excluded.confirmed, updated_at = CURRENT_TIMESTAMP""",
        (book_id, json.dumps(data, ensure_ascii=False), int(confirmed)),
    )
    conn.commit()
    conn.close()
