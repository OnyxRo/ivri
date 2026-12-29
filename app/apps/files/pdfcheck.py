# Checks PDFs with PyMuPDF before and after Stirling-PDF works on them.
#
# Stirling can read a cut-off PDF (a download stopped short, no xref at the
# end) without any error and see only its first page, so Merge quietly drops
# the rest. PyMuPDF rebuilds such a file as it opens it and reads every page.
#
#   python pdfcheck.py <out_dir> <file> [<file> ...]
#
# Prints one JSON object: {"files": [{"file", "pages", "repaired", "clean"}]}.
# "repaired" means PyMuPDF had to rebuild the file to read it; "clean" is then
# a rewritten copy in out_dir/<n>/ under the same name (null otherwise, or when
# out_dir is "-"). A file PyMuPDF can't open at all gets "error" instead.
import json
import os
import sys
import warnings

warnings.filterwarnings("ignore")


def main(argv):
    if len(argv) < 2:
        print("usage: pdfcheck.py <out_dir|-> <file> [<file> ...]", file=sys.stderr)
        return 2
    try:
        import pymupdf
    except ImportError:
        try:
            import fitz as pymupdf
        except ImportError:
            print(json.dumps({"missing": "pymupdf"}))
            return 0
    try:
        pymupdf.TOOLS.mupdf_display_errors(False)
    except Exception:
        pass
    out_dir, files = argv[0], argv[1:]
    result = []
    for i, f in enumerate(files):
        row = {"file": f, "pages": None, "repaired": False, "clean": None}
        try:
            doc = pymupdf.open(f)
            row["pages"] = doc.page_count
            row["repaired"] = bool(doc.is_repaired)
            if row["repaired"] and out_dir != "-" and not doc.needs_pass:
                dest = os.path.join(out_dir, str(i))
                os.makedirs(dest, exist_ok=True)
                clean = os.path.join(dest, os.path.basename(f))
                doc.save(clean, garbage=3, deflate=True)
                row["clean"] = clean
            doc.close()
        except Exception as e:  # not a PDF, or too damaged even for MuPDF
            row["error"] = str(e)[:300]
        result.append(row)
    print(json.dumps({"files": result}))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
