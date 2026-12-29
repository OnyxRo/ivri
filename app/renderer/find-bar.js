// The find bar (Ctrl+F) in Ivri windows. Runs in its own small view so the
// search never matches what's typed here. See core/find.js.
const api = window.ivriFind;
const input = document.getElementById("q");
const count = document.getElementById("n");
let last = "";
let t;

function search(fresh, forward = true) {
  const text = input.value;
  if (!text) { count.textContent = ""; count.classList.remove("none"); last = ""; api.query({ text: "" }); return; }
  api.query({ text, forward, next: !fresh && text === last });
  last = text;
}

input.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => search(true), 120); });
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); search(false, !e.shiftKey); }
  else if (e.key === "Escape") { e.preventDefault(); api.close(); }
});
document.querySelector(".bar").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.d === "close") { api.close(); return; }
  search(false, b.dataset.d === "next");
  input.focus();
});

api.onOpen(() => {
  input.focus();
  input.select();
  if (input.value) { last = ""; search(true); }
});
api.onResult(({ active, matches }) => {
  count.textContent = input.value ? (matches ? `${active} of ${matches}` : "No matches") : "";
  count.classList.toggle("none", !!input.value && !matches);
});
