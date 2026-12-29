"""Quality, size and metadata steps for the Files panel (images, PDF, Word).

Usage: python tidy.py <enhance|shrink|strip> <kind> <input> <output>
  kind is image, pdf or docx.
Exit 0 when the output was written, 3 when there was nothing to do (the
reason is printed), anything else on failure.
"""
import io
import os
import re
import shutil
import sys
import zipfile

from PIL import Image, ImageFilter, ImageSequence

NOTHING = 3
MAX_SIDE = 8000      # never upscale past this
SHRINK_SIDE = 2560   # pictures larger than this are scaled down when shrinking
TARGET_DPI = 300


def nothing(msg):
    print(msg)
    return NOTHING


def fmt_of(path):
    ext = os.path.splitext(path)[1].lower().lstrip(".")
    return {"jpg": "JPEG", "jpeg": "JPEG", "jfif": "JPEG", "png": "PNG", "webp": "WEBP",
            "tif": "TIFF", "tiff": "TIFF", "bmp": "BMP", "gif": "GIF"}.get(ext)


# ---------- Images ----------
def upscale(im):
    """Twice the pixels (Lanczos), capped, with a light sharpen."""
    scale = min(2.0, MAX_SIDE / max(im.size))
    if scale <= 1.05:
        return None
    size = (round(im.width * scale), round(im.height * scale))
    big = im.resize(size, Image.LANCZOS)
    return big.filter(ImageFilter.UnsharpMask(radius=1.2, percent=60, threshold=2))


def save_image(im, out, fmt, src=None, **extra):
    opts = dict(extra)
    if src is not None and src.info.get("icc_profile"):
        opts["icc_profile"] = src.info["icc_profile"]  # color profile, not personal data
    if fmt == "JPEG":
        if im.mode not in ("RGB", "L", "CMYK"):
            im = im.convert("RGB")
        opts.setdefault("quality", 95)
        if opts["quality"] != "keep":
            opts.setdefault("subsampling", 0 if opts["quality"] >= 90 else 2)
    if fmt == "PNG":
        opts.setdefault("optimize", True)
    if fmt == "WEBP":
        opts.setdefault("quality", 92)
    im.save(out, fmt, **opts)


def image_enhance(src, out):
    fmt = fmt_of(out)
    with Image.open(src) as im:
        im.load()
        keep = {k: im.info[k] for k in ("exif",) if k in im.info}
        big = upscale(im)
        if big is None:
            return nothing("This picture is already as large as it gets")
        save_image(big, out, fmt, im, dpi=(TARGET_DPI, TARGET_DPI), **keep)
    return 0


def image_shrink(src, out):
    fmt = fmt_of(out)
    with Image.open(src) as im:
        im.load()
        small = im
        if max(im.size) > SHRINK_SIDE:
            s = SHRINK_SIDE / max(im.size)
            small = im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)
        opts = {}
        if fmt == "JPEG":
            opts = {"quality": 72, "optimize": True, "progressive": True}
        elif fmt == "WEBP":
            opts = {"quality": 70, "method": 6}
        elif fmt == "PNG":
            opts = {"optimize": True, "compress_level": 9}
        elif fmt == "TIFF":
            opts = {"compression": "tiff_adobe_deflate"}
        if "exif" in im.info:
            opts["exif"] = im.info["exif"]
        if im.info.get("dpi") and fmt in ("JPEG", "PNG", "TIFF", "BMP"):
            opts["dpi"] = im.info["dpi"]  # keep the print size
        save_image(small, out, fmt, im, **opts)
    return 0


def image_strip(src, out):
    fmt = fmt_of(out)
    with Image.open(src) as im:
        im.load()
        icc = im.info.get("icc_profile")
        dpi = im.info.get("dpi")  # print size, not personal data
        if fmt == "JPEG" and im.format == "JPEG":
            # Same compression tables, so no quality is lost; only the
            # color profile is carried over, not EXIF, XMP, GPS or comments
            im.info = {}
            opts = {"quality": "keep", "exif": b""}
            if icc:
                opts["icc_profile"] = icc
            if dpi:
                opts["dpi"] = dpi
            im.save(out, "JPEG", **opts)
            return 0
        if fmt == "GIF" and getattr(im, "n_frames", 1) > 1:
            # Every frame, with its timing and looping, and no comments or XMP
            frames = [f.copy() for f in ImageSequence.Iterator(im)]
            for f in frames:
                f.info = {k: v for k, v in f.info.items() if k in ("duration", "transparency", "disposal")}
            frames[0].save(out, "GIF", save_all=True, append_images=frames[1:], loop=im.info.get("loop", 0),
                           duration=[f.info.get("duration", im.info.get("duration", 100)) for f in frames],
                           disposal=[f.info.get("disposal", 2) for f in frames], optimize=False)
            return 0
        opts = {}
        if dpi and fmt in ("PNG", "TIFF", "BMP"):
            opts["dpi"] = dpi
        # A fresh image carries no EXIF, XMP, GPS or comments
        clean = im.copy()
        clean.info = {}
        save_image(clean, out, fmt, im, **opts)
    return 0


# ---------- PDF ----------
def pdf_enhance(src, out):
    import pymupdf
    done = 0
    with pymupdf.open(src) as doc:
        seen = set()
        for page in doc:
            for info in page.get_image_info(xrefs=True):
                xref = info.get("xref")
                if not xref or xref in seen:
                    continue
                seen.add(xref)
                # Only pictures shown below print resolution get more pixels
                x0, y0, x1, y1 = info["bbox"]
                shown_in = max(1e-6, (x1 - x0) / 72)
                if info["width"] / shown_in >= TARGET_DPI:
                    continue
                pix = pymupdf.Pixmap(doc, xref)
                if pix.alpha or pix.n > 3:
                    pix = pymupdf.Pixmap(pymupdf.csRGB, pix)
                im = Image.open(io.BytesIO(pix.tobytes("png")))
                big = upscale(im)
                if big is None:
                    continue
                buf = io.BytesIO()
                big.convert("RGB").save(buf, "JPEG", quality=92)
                page.replace_image(xref, stream=buf.getvalue())
                done += 1
        if not done:
            return nothing("Its text is already sharp and it has no low-resolution pictures")
        doc.save(out, garbage=3, deflate=True)
    return 0


def pdf_shrink(src, out):
    import pymupdf
    with pymupdf.open(src) as doc:
        try:
            doc.rewrite_images(dpi_threshold=160, dpi_target=150, quality=70)
        except TypeError:
            pass  # older PyMuPDF: still saves with compression below
        doc.save(out, garbage=4, deflate=True, deflate_images=True, deflate_fonts=True, clean=True)
    return 0


def pdf_strip(src, out):
    import pymupdf
    with pymupdf.open(src) as doc:
        doc.set_metadata({})
        doc.del_xml_metadata()
        doc.save(out, garbage=3, deflate=True)
    return 0


# ---------- Word ----------
EMPTY_CORE = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
              '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
              'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" '
              'xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"/>')
EMPTY_CUSTOM = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
                '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" '
                'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"/>')


def docx_rewrite(src, out, change):
    with zipfile.ZipFile(src) as zin, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zout:
        for item in zin.infolist():
            data = change(item.filename, zin.read(item.filename))
            zout.writestr(item, data, compress_type=zipfile.ZIP_DEFLATED)
    return 0


# Who wrote a comment or a tracked change, and when. Word keeps names on
# w:comment, w:ins, w:del and friends in every part (document, comments,
# headers, footnotes); the author attribute is required, so it becomes the
# same placeholder Word's own "remove personal information" uses.
AUTHOR_ATTR = re.compile(r"""(\sw:author=)(["']).*?\2""", re.S)
PERSONAL_ATTRS = re.compile(r"""\s(?:w:initials|w:date|w16cex:dateUtc)=(["']).*?\1""", re.S)
# people.xml lists every reviewer with their account (email, user id)
PERSON = re.compile(r"<w15:person\b(?:[^>]*/>|.*?</w15:person>)", re.S)


def docx_strip(src, out):
    def change(name, data):
        if name.startswith("word/") and name.endswith(".xml"):
            try:
                text = data.decode("utf-8")
            except UnicodeDecodeError:  # Word writes UTF-8; leave anything else alone
                return data
            text = AUTHOR_ATTR.sub(r'\1\2Author\2', text)
            text = PERSONAL_ATTRS.sub("", text)
            if name == "word/people.xml":
                text = PERSON.sub("", text)
            return text.encode("utf-8")
        if name == "docProps/core.xml":
            return EMPTY_CORE.encode()
        if name == "docProps/custom.xml":
            return EMPTY_CUSTOM.encode()
        if name == "docProps/app.xml":
            text = data.decode("utf-8")
            for tag in ("Company", "Manager", "Template", "HyperlinkBase"):
                text = re.sub(rf"<{tag}>.*?</{tag}>", f"<{tag}></{tag}>", text, flags=re.S)
            # Word copies the document title here too
            text = re.sub(r"<TitlesOfParts>.*?</TitlesOfParts>",
                          lambda m: re.sub(r"<vt:lpstr>.*?</vt:lpstr>", "<vt:lpstr></vt:lpstr>", m.group(0), flags=re.S),
                          text, flags=re.S)
            return text.encode("utf-8")
        return data
    return docx_rewrite(src, out, change)


def docx_shrink(src, out):
    def change(name, data):
        if not name.startswith("word/media/"):
            return data
        fmt = fmt_of(name)
        if fmt not in ("JPEG", "PNG"):
            return data
        try:
            with Image.open(io.BytesIO(data)) as im:
                im.load()
                small = im
                if max(im.size) > 2000:
                    s = 2000 / max(im.size)
                    small = im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)
                buf = io.BytesIO()
                if fmt == "JPEG":
                    small.convert("RGB").save(buf, "JPEG", quality=72, optimize=True)
                else:
                    small.save(buf, "PNG", optimize=True)
            return buf.getvalue() if buf.tell() < len(data) else data
        except Exception:  # noqa: BLE001 - leave a picture alone if it can't be read
            return data
    return docx_rewrite(src, out, change)


STEPS = {
    ("enhance", "image"): image_enhance, ("shrink", "image"): image_shrink, ("strip", "image"): image_strip,
    ("enhance", "pdf"): pdf_enhance, ("shrink", "pdf"): pdf_shrink, ("strip", "pdf"): pdf_strip,
    ("shrink", "docx"): docx_shrink, ("strip", "docx"): docx_strip,
}


def main() -> int:
    action, kind, src, out = sys.argv[1:5]
    fn = STEPS.get((action, kind))
    if not fn:
        print(f"{action} isn't available for {kind} files", file=sys.stderr)
        return 2
    code = fn(src, out)
    if code == NOTHING and os.path.exists(out):
        os.remove(out)
    return code


if __name__ == "__main__":
    sys.exit(main())
