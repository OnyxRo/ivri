"""Keeps one headless LibreOffice running so document conversions skip its
10 to 20 second start.

Run with LibreOffice's own Python (program\\python.exe, which has the uno
module). Arguments: the soffice path and a profile URL. Reads one JSON
request per line on stdin and answers one JSON line per request on stdout:

  {"id": 1, "in": "C:\\a.docx", "out": "C:\\a.pdf", "filter": "writer_pdf_Export", "options": ""}
  -> {"id": 1, "ok": true}  or  {"id": 1, "ok": false, "error": "..."}

The first line it prints is {"ready": true} once LibreOffice answers.
"""
import json
import os
import subprocess
import sys
import time

import uno
from com.sun.star.beans import PropertyValue


def prop(name, value):
    p = PropertyValue()
    p.Name = name
    p.Value = value
    return p


def say(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def main():
    soffice, profile = sys.argv[1], sys.argv[2]
    pipe = "ivri_lo_%d" % os.getpid()
    office = subprocess.Popen(
        [soffice, "-env:UserInstallation=" + profile, "--headless", "--invisible", "--norestore",
         "--nologo", "--nodefault", "--nolockcheck", "--nocrashreport", "--nofirststartwizard", "--accept=pipe,name=%s;urp;" % pipe],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    local = uno.getComponentContext()
    resolver = local.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", local)
    ctx = None
    until = time.time() + 90
    while time.time() < until:
        if office.poll() is not None:
            say({"ready": False, "error": "LibreOffice stopped while starting"})
            return
        try:
            ctx = resolver.resolve("uno:pipe,name=%s;urp;StarOffice.ComponentContext" % pipe)
            break
        except Exception:
            time.sleep(0.25)
    if ctx is None:
        office.kill()
        say({"ready": False, "error": "LibreOffice didn't answer"})
        return
    desktop = ctx.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", ctx)
    say({"ready": True})

    try:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            req = {}
            try:
                req = json.loads(line)
                doc = desktop.loadComponentFromURL(uno.systemPathToFileUrl(req["in"]), "_blank", 0,
                                                   (prop("Hidden", True), prop("UpdateDocMode", 1)))
                if doc is None:
                    raise RuntimeError("LibreOffice couldn't open the file")
                try:
                    args = [prop("FilterName", req["filter"]), prop("Overwrite", True)]
                    if req.get("options"):
                        args.append(prop("FilterOptions", req["options"]))
                    doc.storeToURL(uno.systemPathToFileUrl(req["out"]), tuple(args))
                finally:
                    doc.close(True)
                say({"id": req.get("id"), "ok": True})
            except Exception as e:  # one bad file mustn't end the helper
                say({"id": req.get("id"), "ok": False, "error": str(e) or e.__class__.__name__})
    finally:
        try:
            desktop.terminate()
        except Exception:
            pass
        try:
            office.wait(10)
        except Exception:
            office.kill()


if __name__ == "__main__":
    main()
