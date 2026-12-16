// Personal profile: the short questions Context Chief asks over time, what it
// learns from how cards are used, and the "ABOUT THE USER" text sent with
// each lookup. Pure functions only (no page or storage access), so it's testable.
//
// Privacy: the profile holds the person's answers and per-type counts
// (e.g. "companies: 40 shown, 12 opened"). Names of things heard are never in it.

export const FIELDS = [
  { key: "investing", label: "Investing / finance", lens: "tickers, market cap, valuation, ownership, recent deals and financing" },
  { key: "law", label: "Law", lens: "courts, case status, holdings, parties and counsel, regulatory exposure" },
  { key: "medicine", label: "Medicine / health", lens: "mechanism, quality of evidence, approvals, guidelines, typical cost" },
  { key: "tech", label: "Tech / engineering", lens: "how it works, architecture, funding, key people, competitors" },
  { key: "sales", label: "Sales / business dev", lens: "company size, decision makers, recent news, buying signals" },
  { key: "consulting", label: "Consulting / strategy", lens: "market size, competitors, strategy, key metrics" },
  { key: "media", label: "Media / journalism", lens: "background, timeline, notable quotes, controversies" },
  { key: "student", label: "Student", lens: "plain-English explanations, context, why it matters" },
];

export const USES = [
  { key: "meetings", label: "Work calls and meetings" },
  { key: "earnings", label: "Earnings calls and investor events" },
  { key: "podcasts", label: "Podcasts and video" },
  { key: "tv", label: "TV, news and sports" },
  { key: "social", label: "Dinners and conversations" },
  { key: "lectures", label: "Lectures and conferences" },
];

export const DENSITY = [
  { key: "low", label: "Just the essentials" },
  { key: "medium", label: "A steady stream" },
  { key: "high", label: "Everything, as fast as possible" },
];

// Asked one at a time, highest leverage first.
export const QUESTIONS = [
  { id: "field", title: "What's your line of work?", why: "So cards skip what you already know and lead with what someone in your field wants.", kind: "choice", options: FIELDS, other: "Or describe it, e.g. credit investor" },
  { id: "uses", title: "What will you mostly use Context Chief for?", why: "So it prioritizes the right kinds of names. Pick any.", kind: "multi", options: USES },
  { id: "density", title: "How much do you want on screen?", why: "You can change this any time.", kind: "choice", options: DENSITY },
  { id: "expertise", title: "Any topics you know cold?", why: "It will skip the basics there and go straight to the non-obvious.", kind: "text", placeholder: "e.g. private credit, semiconductors, NBA" },
  { id: "location", title: "Where are you based?", why: "Helps with local restaurants, teams and officials.", kind: "location", placeholder: "City" },
];

export function emptyProfile() {
  return { answers: {}, stats: {}, meta: { asked: {}, sessions: 0 }, updatedAt: 0 };
}

export function normalize(p) {
  const e = emptyProfile();
  if (!p || typeof p !== "object") return e;
  return {
    answers: { ...(p.answers || {}) },
    stats: { ...(p.stats || {}) },
    meta: { ...e.meta, ...(p.meta || {}), asked: { ...(p.meta?.asked || {}) } },
    updatedAt: Number(p.updatedAt) || 0,
  };
}

export function isAnswered(p, id) {
  const v = p.answers[id];
  return Array.isArray(v) ? v.length > 0 : v != null && v !== "";
}

// The next question worth asking, or null. Skipped questions rest 3 days.
export function nextQuestion(p, now = Date.now()) {
  if (p.meta.noAsk) return null;
  for (const q of QUESTIONS) {
    if (isAnswered(p, q.id)) continue;
    const skipped = p.answers[`${q.id}Skipped`];
    if (skipped && now - skipped < 3 * 864e5) continue;
    return q;
  }
  return null;
}

// Ask after a session that produced a few cards, at most every 4 hours.
export function shouldAsk(p, { cardsThisSession = 0, now = Date.now() } = {}) {
  if (!nextQuestion(p, now)) return false;
  if (cardsThisSession < 2) return false;
  const last = Math.max(0, ...Object.values(p.meta.asked || {}));
  return now - last > 4 * 3600e3;
}

// ---- learning from behavior ----
// "shown" counts every card; "opened" counts Go deeper, a source tap or a thumbs up.
export function recordShown(p, type) {
  const s = p.stats[type] || { shown: 0, opened: 0 };
  p.stats[type] = { ...s, shown: s.shown + 1 };
}
export function recordOpened(p, type) {
  const s = p.stats[type] || { shown: 0, opened: 0 };
  p.stats[type] = { ...s, opened: s.opened + 1 };
}

const PLURAL = { person: "people", company: "companies", organization: "organizations", product: "products", place: "places", event: "events", media: "books, shows and songs", term: "technical terms", question: "answers to questions", other: "other items" };

export function engagementSummary(stats) {
  const rows = Object.entries(stats || {}).filter(([, s]) => s.shown >= 5);
  const shown = rows.reduce((a, [, s]) => a + s.shown, 0);
  const opened = rows.reduce((a, [, s]) => a + Math.min(s.opened, s.shown), 0);
  if (shown < 15 || opened < 3) return "";
  const avg = opened / shown;
  const rate = (s) => Math.min(s.opened, s.shown) / s.shown;
  const hot = rows.filter(([, s]) => rate(s) >= avg * 1.5).sort((a, b) => rate(b[1]) - rate(a[1])).map(([t]) => PLURAL[t] || t);
  const cold = rows.filter(([, s]) => s.shown >= 8 && rate(s) <= avg * 0.3).map(([t]) => PLURAL[t] || t);
  return [
    hot.length ? `Tends to open: ${hot.join(", ")}.` : "",
    cold.length ? `Rarely opens: ${cold.join(", ")} (show only when clearly important).` : "",
  ].filter(Boolean).join(" ");
}

// ---- the text sent to the models ----
export function profileText(p, about = "") {
  const a = p.answers;
  const lines = [];
  const field = FIELDS.find((f) => f.key === a.field);
  const fieldName = field ? field.label.toLowerCase() : a.fieldOther || (typeof a.field === "string" && !field ? a.field : "");
  if (fieldName) {
    const detail = a.fieldOther && field ? ` (${a.fieldOther})` : "";
    lines.push(`Works in ${fieldName}${detail}. Assume fluency with standard terms in this field and don't define them.` +
      (field ? ` Lead with what this person would want: ${field.lens}.` : ""));
  }
  if (Array.isArray(a.uses) && a.uses.length) {
    const uses = a.uses.map((k) => USES.find((u) => u.key === k)?.label.toLowerCase()).filter(Boolean);
    if (uses.length) lines.push(`Mostly uses this during: ${uses.join("; ")}.`);
  }
  if (a.expertise) lines.push(`Knows these areas deeply, so skip basics there and give non-obvious specifics: ${String(a.expertise).slice(0, 200)}.`);
  if (a.location && a.location !== "none") lines.push(`Based in ${String(a.location).slice(0, 80)} (use for local places, teams and officials).`);
  if (a.density === "low") lines.push("Prefers only the most important items.");
  const learned = engagementSummary(p.stats);
  if (learned) lines.push(learned);
  if (about) lines.push(about);
  return lines.join("\n");
}

// Combine this device's profile with the one saved to the account.
// Answers: the newer profile wins, but nothing answered is lost.
// Counts: take the larger, so syncing twice never double-counts.
export function mergeProfiles(local, remote) {
  const L = normalize(local), R = normalize(remote);
  const [newer, older] = L.updatedAt >= R.updatedAt ? [L, R] : [R, L];
  const answers = { ...older.answers, ...newer.answers };
  const stats = {};
  for (const t of new Set([...Object.keys(L.stats), ...Object.keys(R.stats)])) {
    const l = L.stats[t] || { shown: 0, opened: 0 }, r = R.stats[t] || { shown: 0, opened: 0 };
    stats[t] = { shown: Math.max(l.shown, r.shown), opened: Math.max(l.opened, r.opened) };
  }
  const asked = { ...older.meta.asked, ...newer.meta.asked };
  return {
    answers, stats,
    meta: { ...older.meta, ...newer.meta, asked, sessions: Math.max(L.meta.sessions || 0, R.meta.sessions || 0) },
    updatedAt: Math.max(L.updatedAt, R.updatedAt),
  };
}
