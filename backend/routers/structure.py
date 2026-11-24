"""Book structure outline endpoint for the TOC tab.

Read-only: the draft is generated lazily from PDF bookmarks / a text-layer
TOC (ensure_structure), no manual editing, no vision detection, and no
CHAPTER-node writes (that pipeline was removed).
"""
from fastapi import APIRouter, HTTPException

import book_structure as bs

router = APIRouter(tags=["structure"])


def _require_book(book_id: str):
    from database import get_db
    conn = get_db()
    row = conn.execute("SELECT id FROM books WHERE id = ?", (book_id,)).fetchone()
    conn.close()
    if not row:
        raise HTTPException(404, "Book not found")


@router.get("/api/books/{book_id}/structure")
def get_structure(book_id: str):
    _require_book(book_id)
    # New books have no row yet; derive a draft from bookmarks / a local TOC.
    bs.ensure_structure(book_id)
    st = bs.get_structure(book_id)
    if st is None:
        return {"title": None, "author": None, "publisher": None, "offset": None,
                "source": None, "toc": [], "toc_full": [], "confirmed": False}
    return st
