// "Are you still using Context Chief?" check-ins, so a forgotten session
// can't run up a bill. While listening, it asks at 10 minutes, 30 minutes,
// and every 30 minutes after that. Anything other than tapping "Yes" within
// the reply window stops listening automatically.
//
// Times are measured against the wall clock, not by counting timer ticks, so
// if the browser freezes timers (tab in background, iPad asleep) the check is
// still enforced the moment the page wakes up.

export const FIRST_CHECK_MIN = 10;
export const SECOND_CHECK_MIN = 30;
export const REPEAT_EVERY_MIN = 30;
export const REPLY_WINDOW_MS = 2 * 60 * 1000;

// Minutes into a listening session at which check-in number n (0-based) is due:
// 10, 30, 60, 90, 120, ...
export function checkInMinute(n) {
  if (n <= 0) return FIRST_CHECK_MIN;
  if (n === 1) return SECOND_CHECK_MIN;
  return SECOND_CHECK_MIN + (n - 1) * REPEAT_EVERY_MIN;
}

// What should happen right now, given when listening started, how many
// check-ins have been answered "Yes", and when the current question was shown.
export function checkInState({ startedAt, answered, askedAt, now }) {
  if (askedAt) return now - askedAt >= REPLY_WINDOW_MS ? "stop" : "asking";
  return now - startedAt >= checkInMinute(answered) * 60000 ? "ask" : "ok";
}

// Browser wiring. `ui` supplies the dialog and what to do on timeout.
export function createCheckIn(ui) {
  let startedAt = 0, answered = 0, askedAt = 0, timer = null;
  const baseTitle = document.title;

  function tick() {
    if (!startedAt) return;
    const now = Date.now();
    const state = checkInState({ startedAt, answered, askedAt, now });
    if (state === "ask") {
      askedAt = now;
      ui.show(checkInMinute(answered));
      document.title = "Still listening? · " + baseTitle;
    }
    if (state === "asking" || state === "ask") {
      ui.countdown(Math.max(0, Math.ceil((askedAt + REPLY_WINDOW_MS - now) / 1000)));
    }
    if (state === "stop") {
      const mins = checkInMinute(answered);
      end();
      ui.timedOut(mins);
    }
  }

  function begin() {
    end();
    startedAt = Date.now(); answered = 0; askedAt = 0;
    timer = setInterval(tick, 1000);
  }

  function confirm() {
    if (!askedAt) return;
    answered += 1; askedAt = 0;
    document.title = baseTitle;
    ui.hide();
  }

  function end() {
    clearInterval(timer); timer = null;
    startedAt = 0; askedAt = 0;
    document.title = baseTitle;
    ui.hide();
  }

  // Re-check immediately when the page comes back from the background.
  document.addEventListener("visibilitychange", () => { if (!document.hidden) tick(); });

  return { begin, confirm, end, tick };
}
