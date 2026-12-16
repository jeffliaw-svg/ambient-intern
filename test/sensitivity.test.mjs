import { test } from "node:test";
import assert from "node:assert/strict";
import { createGate, barFor } from "../public/sensitivity.js";
import { phraseAt, segmentLine } from "../public/transcript.js";

const items = [
  { name: "Apple", importance: 1, kind: "entity" },
  { name: "Blackstone", importance: 3, kind: "entity" },
  { name: "Jon Gray", importance: 5, kind: "entity" },
  { name: "BREIT", importance: 4, kind: "entity" },
];
const names = (xs) => xs.map((x) => x.name);

test("each level shows only items at or above its bar, most important first", () => {
  assert.deepEqual(names(createGate().pick(items, "high").show), ["Jon Gray", "BREIT", "Blackstone", "Apple"]);
  assert.deepEqual(names(createGate().pick(items, "medium").show), ["Jon Gray", "BREIT", "Blackstone"]);
  assert.deepEqual(names(createGate().pick(items, "low").show), ["Jon Gray", "BREIT"]);
  assert.deepEqual(names(createGate().pick(items, "tap").show), []);
});

test("low caps cards per minute; the rest are skipped, not lost", () => {
  let t = 0; const g = createGate(() => t);
  g.pick(items, "low");
  const second = g.pick([{ name: "KKR", importance: 5, kind: "entity" }], "low");
  assert.deepEqual(names(second.skip), ["KKR"]);
  t = 61000;
  assert.deepEqual(names(g.pick([{ name: "KKR", importance: 5, kind: "entity" }], "low").show), ["KKR"]);
});

test("typed or tapped lookups always go through", () => {
  assert.equal(createGate().pick(items, "tap", { manual: true }).show.length, 4);
});

test("questions clear a lower bar than names, except in tap only", () => {
  assert.equal(barFor("low", "question"), 3);
  assert.equal(barFor("tap", "question"), 3);
  assert.deepEqual(names(createGate().pick([{ name: "q", importance: 3, kind: "question" }], "tap").show), []);
});

test("tapping a capitalised word takes the whole name", () => {
  const w = "Then we talked about Palo Alto Networks, and the spread.".split(" ");
  assert.equal(phraseAt(w, 5), "Palo Alto Networks");
  assert.equal(phraseAt(w, 9), "spread");
  assert.equal(phraseAt("The Blackstone deal".split(" "), 1), "Blackstone");
});

test("marked names are found in the transcript line", () => {
  const terms = new Map([["palo alto networks", { kind: "hit" }], ["apple", { kind: "skip" }]]);
  const { segs } = segmentLine("Palo Alto Networks beat Apple.", terms);
  assert.deepEqual(segs.filter((s) => s.term).map((s) => s.words.join(" ")), ["Palo Alto Networks", "Apple."]);
});
