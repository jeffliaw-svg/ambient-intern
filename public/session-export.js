// End-of-session save and share.
// Pure functions (no DOM) so they can be tested in Node. Everything happens on
// the device: nothing about the notes is sent to our server.
//
// A note looks like:
//   { id, type, name, heardAs, text, more, sources:[{title,url}], moreSources:[{title,url}],
//     useful: bool, deeper: bool, at: ms, state: "done" | "pending" | "error" }

// Which notes to tick by default.
// If the person signalled interest during the session (thumbs up, Go deeper,
// or a spoken question that got answered), recommend just those. Otherwise
// tick everything that finished researching: missing a useful note costs
// more than including an extra one.
export function recommend(notes) {
  const ready = notes.filter((n) => n.state === "done");
  const signalled = ready.filter((n) => n.useful || n.deeper);
  const picked = signalled.length ? ready.filter((n) => n.useful || n.deeper || n.type === "question") : ready;
  return new Set(picked.map((n) => n.id));
}

export function whyRecommended(n) {
  if (n.useful) return "Marked useful";
  if (n.deeper) return "You went deeper";
  if (n.type === "question") return "Question answered";
  return "";
}

const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };

function fmtTime(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
function fmtDate(ms) {
  return new Date(ms).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

export function sessionTitle(notes, now = Date.now()) {
  const first = notes.length ? Math.min(...notes.map((n) => n.at)) : now;
  return `Context Chief notes, ${fmtDate(first)}`;
}

function sessionSpan(notes) {
  if (!notes.length) return "";
  const times = notes.map((n) => n.at);
  const a = fmtTime(Math.min(...times)), b = fmtTime(Math.max(...times));
  return a === b ? a : `${a} to ${b}`;
}

function heading(n) {
  return n.type === "question" ? `Q: ${n.name}` : n.name;
}

// Plain text that reads well in an email body, Notes or Messages.
// Light markdown (bullets, **bold**) is left as is; it's readable raw and
// renders properly if pasted into anything that understands markdown.
export function toPlainText(notes, opts = {}) {
  const { includeSources = true } = opts;
  const out = [sessionTitle(notes), `${notes.length} note${notes.length === 1 ? "" : "s"} · ${sessionSpan(notes)}`, ""];
  for (const n of notes) {
    out.push("", heading(n).toUpperCase(), `${n.type === "question" ? "answer" : n.type} · ${fmtTime(n.at)}${n.heardAs ? ` · heard as "${n.heardAs}"` : ""}`, "");
    out.push(tidy(n.text, includeSources));
    if (n.more) {
      const d = tidy(n.more, includeSources);
      out.push("", "Deeper:", n.moreSources?.length ? d.replace(/\[(\d+)\]/g, "[D$1]") : d);
    }
    if (includeSources) {
      const src = sourceList(n);
      if (src.length) out.push("", "Sources:", ...src.map((s) => `${s.label} ${s.title ? s.title + " - " : ""}${s.url}`));
    }
  }
  out.push("", "", "Saved from Context Chief. Only the notes you picked; no transcript.");
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

// Rich version for the clipboard and the PDF: headings, bullets, live links.
export function toHtml(notes, opts = {}) {
  const { includeSources = true } = opts;
  const parts = [`<h1>${esc(sessionTitle(notes))}</h1>`,
    `<p class="meta">${notes.length} note${notes.length === 1 ? "" : "s"} · ${esc(sessionSpan(notes))}</p>`];
  for (const n of notes) {
    parts.push(`<section class="note">`,
      `<p class="kicker">${esc(n.type === "question" ? "answer" : n.type)} · ${esc(fmtTime(n.at))}${n.heardAs ? ` · heard as “${esc(n.heardAs)}”` : ""}</p>`,
      `<h2>${esc(heading(n))}</h2>`,
      mdToHtml(n.text, includeSources ? n.sources : null));
    if (n.more) parts.push(`<h3>Deeper</h3>`, n.moreSources?.length ? mdToHtml(n.more, includeSources ? n.moreSources : null, "D") : mdToHtml(n.more, includeSources ? n.sources : null));
    if (includeSources) {
      const src = sourceList(n);
      if (src.length) parts.push(`<p class="sources">${src.map((s) => `${esc(s.label)} <a href="${esc(s.url)}">${esc(s.title || host(s.url))}</a> <span>(${esc(host(s.url))})</span>`).join("<br>")}</p>`);
    }
    parts.push(`</section>`);
  }
  parts.push(`<p class="foot">Saved from Context Chief. Only the notes you picked; no transcript.</p>`);
  return parts.join("\n");
}

// Body sources are [1]..[n]; if "Go deeper" brought its own sources, they're
// listed after as [D1]..[Dn] and the deeper text's citations are relabelled.
function sourceList(n) {
  const a = (n.sources || []).slice(0, 6).map((s, i) => ({ ...s, label: `[${i + 1}]` }));
  const b = n.more && n.moreSources?.length ? n.moreSources.slice(0, 6).map((s, i) => ({ ...s, label: `[D${i + 1}]` })) : [];
  return [...a, ...b];
}

function tidy(text, keepCites) {
  let t = String(text || "").split("\n").map((l) => l.trim().replace(/^#+\s*/, "").replace(/^[•*] /, "- ")).filter(Boolean).join("\n");
  if (!keepCites) t = t.replace(/\s?\[\d+\]/g, "");
  return t;
}

function esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

function mdToHtml(text, sources, prefix = "") {
  const cite = (s) => sources
    ? s.replace(/\[(\d+)\]/g, (m, k) => { const src = sources[Number(k) - 1]; return src ? `<a href="${esc(src.url)}">[${prefix}${k}]</a>` : m; })
    : s.replace(/\s?\[\d+\]/g, "");
  const fmt = (s) => cite(esc(s)).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  let html = "", inList = false;
  for (const line of String(text || "").split("\n")) {
    const t = line.trim();
    if (!t) continue;
    if (/^[-•*] /.test(t)) {
      if (!inList) { html += "<ul>"; inList = true; }
      html += `<li>${fmt(t.slice(2))}</li>`;
    } else {
      if (inList) { html += "</ul>"; inList = false; }
      html += `<p>${fmt(t.replace(/^#+\s*/, ""))}</p>`;
    }
  }
  return html + (inList ? "</ul>" : "");
}
