// Sensitivity: how much Context Chief researches on its own.
// The spotter rates every name and question 1-5 for importance; each level
// shows only items at or above its bar, caps how many new cards appear per
// minute, and batches speech so fewer spotting calls are made (cheaper).
// Anything not researched stays tappable in the transcript.

export const LEVELS = {
  tap:    { label: "Tap only", hint: "Nothing automatic. Tap words in the transcript to research them.", spot: false, min: 6, perMin: 0, batchMs: 0 },
  low:    { label: "Low",      hint: "Only what's central to the conversation. About 2 cards a minute at most.", spot: true, min: 4, perMin: 2, batchMs: 10000 },
  medium: { label: "Medium",   hint: "Relevant names and questions. About 5 cards a minute at most.", spot: true, min: 3, perMin: 5, batchMs: 4000 },
  high:   { label: "High",     hint: "Everything worth a look, as fast as it's heard.", spot: true, min: 1, perMin: Infinity, batchMs: 0 },
};
export const ORDER = ["tap", "low", "medium", "high"];
export const DEFAULT_LEVEL = "medium";

export function levelOf(key) { return LEVELS[key] ? key : DEFAULT_LEVEL; }

// Questions asked out loud are usually worth answering, so they clear a
// slightly lower bar than names (but never in Tap only).
export function barFor(level, kind) {
  const lv = LEVELS[level];
  return kind === "question" ? Math.min(lv.min, 3) : lv.min;
}

// Decides which spotted items become cards. `recent` holds the times cards
// were shown, for the per-minute cap. Manual requests (typed or tapped) always pass.
export function createGate(now = () => Date.now()) {
  let recent = [];
  return {
    pick(items, level, { manual = false } = {}) {
      const lv = LEVELS[level];
      const sorted = [...items].sort((a, b) => (b.importance || 0) - (a.importance || 0));
      if (manual) return { show: sorted, skip: [] };
      const t = now();
      recent = recent.filter((x) => t - x < 60000);
      const show = [], skip = [];
      for (const it of sorted) {
        const ok = lv.spot && (it.importance || 3) >= barFor(level, it.kind) && recent.length < lv.perMin;
        if (ok) { show.push(it); recent.push(t); } else skip.push(it);
      }
      return { show, skip };
    },
  };
}
