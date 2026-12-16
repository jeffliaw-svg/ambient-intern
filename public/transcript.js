// The live transcript strip at the top of the feed.
// Shows the last few minutes of speech (memory only, never saved). Names the
// app researched are underlined solid (tap to jump to the card); names it
// spotted but held back are underlined dotted (tap to research). Tapping any
// other word researches it: a run of capitalised words ("Palo Alto Networks")
// is taken as one name. Selecting text (long-press on iPad/iPhone, drag on a
// computer) offers a "Search" button for any phrase.

const STOP = new Set(["the", "a", "an", "and", "but", "or", "so", "i", "we", "you", "he", "she", "it", "they", "my", "our", "your", "his", "her", "their", "this", "that", "is", "was", "of", "in", "on", "at", "to", "for", "with", "if", "when", "yeah", "yes", "no", "okay", "ok", "well", "um", "uh", "like"]);

export const norm = (w) => String(w).toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
const clean = (w) => String(w).replace(/^[^\p{L}\p{N}$]+|[^\p{L}\p{N}%]+$/gu, "");
const isCap = (w) => /^\p{Lu}/u.test(clean(w)) || /^\p{N}/u.test(clean(w));
const endsClause = (w) => /[.,;:!?)"”]$/.test(w);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// The phrase to research when someone taps word i of a line.
// Capitalised words expand to the whole run of capitalised neighbours,
// stopping at punctuation and trimming filler like "The" or "I" at the edges.
export function phraseAt(words, i) {
  if (!isCap(words[i]) || STOP.has(norm(words[i])) && !isCap(words[i + 1] || "")) return clean(words[i]);
  let a = i, b = i;
  while (a > 0 && isCap(words[a - 1]) && !endsClause(words[a - 1])) a--;
  while (b < words.length - 1 && isCap(words[b + 1]) && !endsClause(words[b])) b++;
  while (a < i && STOP.has(norm(words[a]))) a++;
  while (b > i && STOP.has(norm(words[b]))) b--;
  return words.slice(a, b + 1).map(clean).join(" ");
}

// Split a line into words and find which runs match marked terms (longest first).
// Returns [{words:[...], term?}] segments.
export function segmentLine(text, terms) {
  const words = text.split(/\s+/).filter(Boolean);
  const byFirst = new Map();
  for (const [key, t] of terms) {
    const parts = key.split(/\s+/).map(norm).filter(Boolean);
    if (!parts.length) continue;
    if (!byFirst.has(parts[0])) byFirst.set(parts[0], []);
    byFirst.get(parts[0]).push({ parts, t });
  }
  for (const list of byFirst.values()) list.sort((x, y) => y.parts.length - x.parts.length);
  const out = [];
  for (let i = 0; i < words.length;) {
    const cands = byFirst.get(norm(words[i])) || [];
    const hit = cands.find(({ parts }) => parts.every((p, k) => norm(words[i + k] || "") === p));
    if (hit) { out.push({ words: words.slice(i, i + hit.parts.length), term: hit.t, start: i }); i += hit.parts.length; }
    else { out.push({ words: [words[i]], start: i }); i++; }
  }
  return { words, segs: out };
}

export function createTranscript(root, { getFinals, onSearch, onJump, windowMs = 120000 }) {
  const box = root.querySelector(".txLines");
  const label = root.querySelector(".txWindow");
  const selBtn = root.querySelector(".txSearchSel");
  const terms = new Map(); // lowercased phrase -> { kind: "hit" | "skip", item }
  let interimEl = null, lines = [];

  function atBottom() { return box.scrollHeight - box.scrollTop - box.clientHeight < 40; }

  function render() {
    const stick = atBottom();
    const cut = Date.now() - windowMs;
    const finals = getFinals().filter((f) => f.t >= cut);
    lines = finals.map((f) => segmentLine(f.text, terms));
    box.innerHTML = lines.map((line, li) => `<p>${line.segs.map((s) => {
      const txt = esc(s.words.join(" "));
      if (s.term) return `<span class="term ${s.term.kind}" data-l="${li}" data-i="${s.start}" data-n="${s.words.length}">${txt}</span>`;
      return `<span class="w" data-l="${li}" data-i="${s.start}">${txt}</span>`;
    }).join(" ")}</p>`).join("");
    interimEl = document.createElement("p");
    interimEl.className = "interim";
    box.append(interimEl);
    root.classList.toggle("hasText", finals.length > 0);
    if (stick) box.scrollTop = box.scrollHeight;
  }

  function interim(text) {
    const stick = atBottom();
    if (!interimEl || !interimEl.isConnected) render();
    interimEl.textContent = text || "";
    if (text) root.classList.add("hasText");
    if (stick) box.scrollTop = box.scrollHeight;
  }

  function mark(phrase, kind, item) {
    const key = String(phrase || "").toLowerCase().trim();
    if (!key) return;
    const prev = terms.get(key);
    if (prev && prev.kind === "hit" && kind === "skip") return; // never downgrade
    terms.set(key, { kind, item });
    render();
  }

  function setWindow(ms) {
    windowMs = ms;
    label.textContent = ms >= 60000 ? `last ${Math.round(ms / 60000)} min` : `last ${Math.round(ms / 1000)} sec`;
    render();
  }

  function selectedText() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !box.contains(sel.anchorNode)) return "";
    return sel.toString().replace(/\s+/g, " ").trim().replace(/^[^\p{L}\p{N}$]+|[^\p{L}\p{N}%]+$/gu, "");
  }

  box.addEventListener("click", (e) => {
    if (selectedText()) return; // finishing a drag-select, not a tap
    const el = e.target.closest(".term, .w");
    if (!el) return;
    const line = lines[Number(el.dataset.l)];
    if (!line) return;
    const context = line.words.join(" ");
    if (el.classList.contains("term")) {
      const term = line.segs.find((s) => s.start === Number(el.dataset.i))?.term;
      if (term?.kind === "hit") return onJump(term.item);
      if (term?.item) return onSearch({ ...term.item, context }, el);
    }
    const phrase = phraseAt(line.words, Number(el.dataset.i));
    if (phrase.length < 2) return;
    onSearch({ name: phrase, context }, el);
  });

  document.addEventListener("selectionchange", () => {
    const t = selectedText();
    selBtn.hidden = !t || t.length < 2;
    if (t) selBtn.textContent = `Search “${t.length > 40 ? t.slice(0, 40) + "…" : t}”`;
  });
  // pointerdown keeps the selection alive on iOS until the tap lands.
  selBtn.addEventListener("pointerdown", (e) => e.preventDefault());
  selBtn.addEventListener("click", () => {
    const t = selectedText();
    if (!t) return;
    window.getSelection().removeAllRanges();
    selBtn.hidden = true;
    onSearch({ name: t, context: "" }, null);
  });

  setInterval(render, 10000); // let old lines roll off
  setWindow(windowMs);
  return { render, interim, mark, setWindow, terms };
}
