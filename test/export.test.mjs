// End-of-session export: which notes are pre-ticked, and what gets shared.
import { test } from "node:test";
import assert from "node:assert/strict";
import { recommend, toPlainText, toHtml } from "../public/session-export.js";

const t0 = new Date(2026, 11, 13, 9, 14).getTime();
const note = (id, extra = {}) => ({
  id, type: "company", name: `Co ${id}`, heardAs: "", text: `Co ${id} makes things [1].\n- Founded 1999 [2]`,
  more: "", sources: [{ title: "Home", url: "https://www.co.example/" }, { title: "Wiki", url: "https://wiki.example/co" }],
  moreSources: [], useful: false, deeper: false, at: t0 + id * 60000, state: "done", ...extra,
});

test("ticks every finished note when nothing was flagged", () => {
  const notes = [note(1), note(2), note(3, { state: "pending" }), note(4, { state: "error" })];
  assert.deepEqual([...recommend(notes)].sort(), [1, 2]);
});

test("recommends flagged notes and answered questions once anything is flagged", () => {
  const notes = [note(1), note(2, { useful: true }), note(3, { deeper: true }), note(4, { type: "question" }), note(5, { useful: true, state: "pending" })];
  assert.deepEqual([...recommend(notes)].sort(), [2, 3, 4]);
});

test("plain text has the notes, sources and no transcript", () => {
  const txt = toPlainText([note(1, { heardAs: "co won" })]);
  assert.match(txt, /^Context Chief notes, /);
  assert.match(txt, /CO 1\n/);
  assert.match(txt, /heard as "co won"/);
  assert.match(txt, /- Founded 1999 \[2\]/);
  assert.match(txt, /\[1\] Home - https:\/\/www\.co\.example\//);
  assert.match(txt, /no transcript/);
});

test("sources can be left out, including inline citations", () => {
  const txt = toPlainText([note(1)], { includeSources: false });
  assert.doesNotMatch(txt, /\[\d\]/);
  assert.doesNotMatch(txt, /https:/);
  const html = toHtml([note(1)], { includeSources: false });
  assert.doesNotMatch(html, /href=/);
});

test("deeper sections get their own D-numbered sources", () => {
  const n = note(1, { more: "Revenue grew 20% [1].", moreSources: [{ title: "10-K", url: "https://sec.example/10k" }], deeper: true });
  const txt = toPlainText([n]);
  assert.match(txt, /Deeper:\nRevenue grew 20% \[D1\]\./);
  assert.match(txt, /\[D1\] 10-K - https:\/\/sec\.example\/10k/);
  const html = toHtml([n]);
  assert.match(html, /<a href="https:\/\/sec\.example\/10k">\[D1\]<\/a>/);
  assert.match(html, /<a href="https:\/\/www\.co\.example\/">\[1\]<\/a>/);
});

test("html escapes content and links citations", () => {
  const html = toHtml([note(1, { name: "<script>x</script>", text: "**Bold** fact [1]" })]);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /<b>Bold<\/b> fact <a href="https:\/\/www\.co\.example\/">\[1\]<\/a>/);
});

test("questions are labelled as answers", () => {
  const html = toHtml([note(1, { type: "question", name: "How big is the market?" })]);
  assert.match(html, /<h2>Q: How big is the market\?<\/h2>/);
  assert.match(html, /class="kicker">answer/);
});
