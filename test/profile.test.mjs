import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyProfile, nextQuestion, shouldAsk, recordShown, recordOpened, profileText, engagementSummary, mergeProfiles, QUESTIONS } from "../public/profile-core.js";

test("asks the highest-leverage unanswered question first, and rests skipped ones", () => {
  const p = emptyProfile();
  assert.equal(nextQuestion(p).id, "field");
  p.answers.field = "investing";
  assert.equal(nextQuestion(p).id, "uses");
  p.answers.usesSkipped = Date.now();
  assert.equal(nextQuestion(p).id, "density");
  assert.equal(nextQuestion(p, Date.now() + 4 * 864e5).id, "uses");
  p.meta.noAsk = true;
  assert.equal(nextQuestion(p), null);
});

test("only asks after a session with a few cards, at most every 4 hours", () => {
  const p = emptyProfile();
  assert.equal(shouldAsk(p, { cardsThisSession: 0 }), false);
  assert.equal(shouldAsk(p, { cardsThisSession: 3 }), true);
  p.meta.asked.field = Date.now();
  assert.equal(shouldAsk(p, { cardsThisSession: 3 }), false);
  assert.equal(shouldAsk(p, { cardsThisSession: 3, now: Date.now() + 5 * 3600e3 }), true);
});

test("profile text tells the models the field, uses, expertise and location", () => {
  const p = emptyProfile();
  Object.assign(p.answers, { field: "investing", fieldOther: "credit investor", uses: ["earnings", "meetings"], expertise: "private credit", location: "Chicago, IL", density: "high" });
  const t = profileText(p, "Own a Garmin.");
  assert.match(t, /Works in investing \/ finance \(credit investor\)/);
  assert.match(t, /tickers, market cap/);
  assert.match(t, /earnings calls and investor events; work calls and meetings/);
  assert.match(t, /skip basics there.*private credit/);
  assert.match(t, /Based in Chicago, IL/);
  assert.match(t, /Own a Garmin\./);
  p.answers.location = "none";
  assert.doesNotMatch(profileText(p), /Based in/);
});

test("free-text field works without a preset", () => {
  const p = emptyProfile();
  p.answers.field = "architect"; p.answers.fieldOther = "architect";
  assert.match(profileText(p), /Works in architect\./);
});

test("learns which kinds of cards get opened", () => {
  const p = emptyProfile();
  for (let i = 0; i < 10; i++) recordShown(p, "company");
  for (let i = 0; i < 6; i++) recordOpened(p, "company");
  for (let i = 0; i < 10; i++) recordShown(p, "place");
  for (let i = 0; i < 10; i++) recordShown(p, "person");
  for (let i = 0; i < 2; i++) recordOpened(p, "person");
  const s = engagementSummary(p.stats);
  assert.match(s, /Tends to open: companies/);
  assert.match(s, /Rarely opens: places/);
  assert.match(profileText(p), /Tends to open/);
  assert.equal(engagementSummary({ company: { shown: 3, opened: 3 } }), "");
});

test("merging keeps every answer and never double-counts", () => {
  const a = emptyProfile(); a.answers.field = "law"; a.stats.person = { shown: 10, opened: 2 }; a.updatedAt = 100;
  const b = emptyProfile(); b.answers.field = "tech"; b.answers.location = "NYC"; b.stats.person = { shown: 7, opened: 4 }; b.updatedAt = 200;
  const m = mergeProfiles(a, b);
  assert.equal(m.answers.field, "tech");
  assert.equal(m.answers.location, "NYC");
  assert.deepEqual(m.stats.person, { shown: 10, opened: 4 });
  assert.deepEqual(mergeProfiles(m, m).stats, m.stats);
  assert.equal(QUESTIONS.length, 5);
});
