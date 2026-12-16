import test from "node:test";
import assert from "node:assert/strict";
import { checkInMinute, checkInState, REPLY_WINDOW_MS } from "../public/checkin.js";

test("asks at 10, 30, then every 30 minutes", () => {
  assert.deepEqual([0, 1, 2, 3, 4].map(checkInMinute), [10, 30, 60, 90, 120]);
});

test("asks when due, stops if no Yes within the reply window", () => {
  const startedAt = 0, min = 60000;
  assert.equal(checkInState({ startedAt, answered: 0, askedAt: 0, now: 9.9 * min }), "ok");
  assert.equal(checkInState({ startedAt, answered: 0, askedAt: 0, now: 10 * min }), "ask");
  assert.equal(checkInState({ startedAt, answered: 0, askedAt: 10 * min, now: 10 * min + REPLY_WINDOW_MS - 1 }), "asking");
  assert.equal(checkInState({ startedAt, answered: 0, askedAt: 10 * min, now: 10 * min + REPLY_WINDOW_MS }), "stop");
  assert.equal(checkInState({ startedAt, answered: 1, askedAt: 0, now: 29 * min }), "ok");
  assert.equal(checkInState({ startedAt, answered: 1, askedAt: 0, now: 30 * min }), "ask");
});

test("a page asleep past the deadline is stopped when it wakes", () => {
  // Asked at 10 min, then the device slept for an hour.
  assert.equal(checkInState({ startedAt: 0, answered: 0, askedAt: 600000, now: 4200000 }), "stop");
});
