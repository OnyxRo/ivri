// Shown instead of the pages while this PC has no Beacon data: what it is, how
// big, one button, then progress. needData() is false once the data is here.
"use strict";
window.needData = async () => {
  const first = await window.beacon.data().catch(() => null);
  if (!first || first.ready || !first.canGet) return false;
  document.querySelectorAll("header.top .gsearch, #tabs, main").forEach((e) => { e.style.display = "none"; });
  const box = document.createElement("div");
  box.className = "getdata";
  document.body.append(box);
  const gb = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
  const say = (html) => { box.innerHTML = `<i class="ph-light ph-bank"></i><h1>Beacon Hill Data</h1>${html}`; };

  async function offer(problem = "") {
    say(`<p>Massachusetts bills, votes, hearings, campaign money, elections and budgets, from public records.</p><p class="sub" id="gdsize">Checking the size</p>${problem ? `<p class="gderr"></p>` : ""}<button class="btn" id="gdget">Download the data</button>`);
    if (problem) box.querySelector(".gderr").textContent = problem;
    box.querySelector("#gdget").onclick = get;
    const s = await window.beacon.dataSize().catch(() => null);
    const line = box.querySelector("#gdsize");
    if (line) line.textContent = s && s.bytes ? `${gb(s.bytes)} to download, ${gb(s.rawBytes)} on disk. It stays on this PC and updates by itself.` : "It stays on this PC and updates by itself.";
  }
  async function get() {
    say(`<p>Downloading. You can leave this page; it carries on.</p><div class="gdbar"><i></i></div><p class="sub" id="gdat">Starting</p>`);
    const draw = async () => {
      const s = await window.beacon.data().catch(() => null), bar = box.querySelector(".gdbar i"), at = box.querySelector("#gdat");
      if (!s || !bar || !s.progress) return;
      const { done, total } = s.progress;
      bar.style.width = `${Math.min(100, (100 * done) / total)}%`;
      at.textContent = done >= total ? "Unpacking" : `${gb(done)} of ${gb(total)}`;
    };
    const t = setInterval(draw, 700);
    try { await window.beacon.data("get"); location.reload(); }
    catch (err) { offer(String(err.message || err).replace(/^.*?Error: /, "")); }
    finally { clearInterval(t); }
  }
  if (first.running) get(); else offer();
  return true;
};
