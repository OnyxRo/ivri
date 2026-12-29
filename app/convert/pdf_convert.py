"""PDF conversions for the Files panel.

Usage: python pdf_convert.py <mode> <input> <output> [all|first]
  docx   PDF to an editable Word document (pdf2docx)
  txt    PDF to plain text, page by page
  html   PDF to a web page
  png    PDF pages to images. With "all", page 2 onward are saved as
  jpg    "<name> (page 2).png" and so on next to the output.
  topdf  an image, XPS or EPUB file to PDF

Progress goes to stdout as "PROGRESS done/total" lines, which the Files
panel turns into its progress ring.
"""
import logging
import os
import re
import sys


def progress(done, total) -> None:
    print(f"PROGRESS {done}/{total}", flush=True)


class Pdf2DocxProgress(logging.Handler):
    """pdf2docx logs "[3/4] Parsing pages...", then "(i/n) Page p" for each
    page, then "[4/4] Creating pages..." and each page again. Parsing is the
    first 60% of the ring, creating the rest."""

    def __init__(self):
        super().__init__(logging.INFO)
        self.stage = 0

    def emit(self, record):
        try:
            msg = record.getMessage()
        except Exception:
            return
        m = re.search(r"\[(\d)/4\]", msg)
        if m:
            self.stage = int(m.group(1))
            progress({1: 1, 2: 3, 3: 5, 4: 60}.get(self.stage, 0), 100)
            return
        m = re.match(r"\((\d+)/(\d+)\) Page", msg)
        if m and int(m.group(2)) > 0:
            share = int(m.group(1)) / int(m.group(2))
            if self.stage == 3:
                progress(round(5 + 55 * share), 100)
            elif self.stage == 4:
                progress(round(60 + 40 * share), 100)


def main() -> int:
    mode, src, out = sys.argv[1], sys.argv[2], sys.argv[3]
    every_page = len(sys.argv) > 4 and sys.argv[4] == "all"

    if mode == "docx":
        from pdf2docx import Converter
        logging.getLogger().addHandler(Pdf2DocxProgress())
        cv = Converter(src)
        try:
            cv.convert(out)
        finally:
            cv.close()
        return 0

    import pymupdf

    if mode == "topdf":
        with pymupdf.open(src) as doc:
            data = doc.convert_to_pdf()
        with open(out, "wb") as f:
            f.write(data)
        return 0

    def pages(doc, fn, total=None):
        """fn(page) for each page, reporting progress as it goes"""
        total = total or doc.page_count
        out = []
        for i, page in enumerate(doc):
            if i >= total:
                break
            out.append(fn(page))
            progress(i + 1, total)
        return out

    with pymupdf.open(src) as doc:
        if mode == "txt":
            text = pages(doc, lambda page: page.get_text())
            with open(out, "w", encoding="utf-8") as f:
                f.write("\n\f\n".join(text))
        elif mode == "html":
            body = "\n".join(pages(doc, lambda page: page.get_text("html")))
            with open(out, "w", encoding="utf-8") as f:
                f.write(f"<!doctype html><meta charset=\"utf-8\"><body>{body}</body>")
        elif mode in ("png", "jpg"):
            base, ext = os.path.splitext(out)
            count = doc.page_count if every_page else 1
            for i, page in enumerate(doc):
                if i >= count:
                    break
                target = out if i == 0 else f"{base} (page {i + 1}){ext}"
                page.get_pixmap(dpi=150).save(target)
                progress(i + 1, count)
        else:
            print(f"unknown mode {mode}", file=sys.stderr)
            return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
