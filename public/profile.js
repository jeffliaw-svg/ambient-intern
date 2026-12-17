// Personalization on the page: asks one short question at a time after a
// session, learns from which cards get opened, keeps the profile on this
// device, and syncs it to an account when the person signs in.
import { QUESTIONS, FIELDS, USES, DENSITY, emptyProfile, normalize, nextQuestion, shouldAsk, isAnswered,
  recordShown, recordOpened, profileText as buildText, mergeProfiles, engagementSummary } from "./profile-core.js";
import * as account from "./account.js";

const $ = (s, root = document) => root.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const KEY = "ai.me";

let profile = load();
function load() { try { return normalize(JSON.parse(localStorage.getItem(KEY) || "null")); } catch { return emptyProfile(); } }
function save({ touch = true } = {}) {
  if (touch) profile.updatedAt = Date.now();
  localStorage.setItem(KEY, JSON.stringify(profile));
  schedulePush();
}
const about = () => localStorage.getItem("ai.profile") || "";

// The text sent with each lookup as "ABOUT THE USER".
export function profileText(aboutText = about()) { return buildText(profile, aboutText); }
export function getProfile() { return profile; }

function answer(id, value) {
  profile.answers[id] = value;
  delete profile.answers[`${id}Skipped`];
  if (id === "density") localStorage.setItem("ai.level", value); // the sensitivity setting
  save();
}

// ---------- learning from what gets opened ----------
let cardsThisSession = 0, listeningSince = 0;
function typeOf(card) { return (card.querySelector(".type")?.textContent || "other").trim().toLowerCase() || "other"; }
function watchFeed() {
  const feed = $("#feed");
  if (!feed) return;
  new MutationObserver((muts) => {
    let n = 0;
    for (const m of muts) for (const el of m.addedNodes) {
      if (el.nodeType === 1 && el.classList.contains("card") && !el.classList.contains("error") && !el._counted) {
        el._counted = true; recordShown(profile, typeOf(el)); n++;
      }
    }
    if (n) { cardsThisSession += n; save({ touch: false }); }
  }).observe(feed, { childList: true });
  // Go deeper, a source link, or thumbs up count as "opened" (once per card).
  feed.addEventListener("click", (e) => {
    const card = e.target.closest?.(".card");
    if (!card || card._opened) return;
    if (e.target.closest(".moreBtn, .goodBtn, .sources a, .body a, .more a")) {
      card._opened = true; recordOpened(profile, typeOf(card)); save({ touch: false });
    }
  });
}

// ---------- listening sessions ----------
let minutesTimer = null, reportedAt = 0;
export function onListenStart() {
  cardsThisSession = 0; listeningSince = reportedAt = Date.now();
  account.reportMinutes(0, { newSession: true });
  clearInterval(minutesTimer);
  minutesTimer = setInterval(() => flushMinutes(), 5 * 60e3);
}
function flushMinutes(closing = false) {
  if (!reportedAt) return;
  const now = Date.now();
  account.reportMinutes((now - reportedAt) / 60e3, { closing });
  reportedAt = now;
}
export function onListenStop() {
  if (!listeningSince) return;
  flushMinutes(); clearInterval(minutesTimer); reportedAt = 0; listeningSince = 0;
  profile.meta.sessions = (profile.meta.sessions || 0) + 1; save({ touch: false });
  if (shouldAsk(profile, { cardsThisSession })) setTimeout(() => askNext(), 800);
  else maybeAskAccount();
}
addEventListener("pagehide", () => { if (listeningSince) flushMinutes(true); });

// ---------- one question at a time, as a card at the top of the feed ----------
function renderQuestion(q, host, onAnswered) {
  const a = profile.answers;
  let html = "";
  if (q.kind === "choice" || q.kind === "multi") {
    const chosen = q.kind === "multi" ? new Set(a[q.id] || []) : new Set([a[q.id]]);
    html += `<div class="chips">${q.options.map((o) => `<button type="button" class="chip${chosen.has(o.key) ? " on" : ""}" data-k="${o.key}">${esc(o.label)}</button>`).join("")}</div>`;
    if (q.other) html += `<div class="askRow"><input class="askInput" placeholder="${esc(q.other)}" value="${esc(a.fieldOther || "")}"><button type="button" class="askSave">Save</button></div>`;
    if (q.kind === "multi") html += `<div class="askRow end"><button type="button" class="primary askDone">Done</button></div>`;
  } else if (q.kind === "text") {
    html += `<div class="askRow"><input class="askInput" placeholder="${esc(q.placeholder)}" value="${esc(a[q.id] || "")}"><button type="button" class="primary askSave">Save</button></div>`;
  } else if (q.kind === "location") {
    const guess = account.locationGuess();
    if (guess && !a.location) html += `<p class="askGuess">Looks like you're near <b>${esc(guess)}</b>.</p><div class="chips"><button type="button" class="chip" data-use="${esc(guess)}">Use ${esc(guess)}</button><button type="button" class="chip" data-use="none">Don't use location</button></div>`;
    else html += `<div class="chips"><button type="button" class="chip${a.location === "none" ? " on" : ""}" data-use="none">Don't use location</button></div>`;
    html += `<div class="askRow"><input class="askInput" placeholder="${guess ? "Somewhere else? City" : "City"}" value="${esc(a.location && a.location !== "none" ? a.location : "")}"><button type="button" class="askSave">Save</button></div>`;
  }
  host.innerHTML = html;
  const input = $(".askInput", host);
  host.querySelectorAll(".chip[data-k]").forEach((b) => b.onclick = () => {
    if (q.kind === "multi") { b.classList.toggle("on"); return; }
    if (q.id === "field") delete profile.answers.fieldOther;
    answer(q.id, b.dataset.k); onAnswered();
  });
  host.querySelectorAll(".chip[data-use]").forEach((b) => b.onclick = () => { answer("location", b.dataset.use); onAnswered(); });
  const done = $(".askDone", host);
  if (done) done.onclick = () => { answer(q.id, [...host.querySelectorAll(".chip.on")].map((b) => b.dataset.k)); onAnswered(); };
  const saveBtn = $(".askSave", host);
  const submit = () => {
    const v = input.value.trim();
    if (!v) return input.focus();
    if (q.id === "field") { profile.answers.fieldOther = v; answer("field", profile.answers.field && FIELDS.some((f) => f.key === profile.answers.field) ? profile.answers.field : v); }
    else answer(q.id, v);
    onAnswered();
  };
  if (saveBtn) saveBtn.onclick = submit;
  if (input) input.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } };
}

function askCard() {
  $("#askCard")?.remove();
  const card = document.createElement("article");
  card.id = "askCard"; card.className = "askCard";
  $("#feed").prepend(card);
  return card;
}

export function askNext() {
  const q = nextQuestion(profile);
  if (!q) { $("#askCard")?.remove(); return maybeAskAccount(true); }
  profile.meta.asked[q.id] = Date.now(); save({ touch: false });
  const n = QUESTIONS.indexOf(q) + 1;
  const card = askCard();
  card.innerHTML = `<div class="askHead"><span class="eyebrow">Tailor your cards · ${n} of ${QUESTIONS.length}</span><button type="button" class="iconBtn askClose" aria-label="Close">✕</button></div>
    <h3>${esc(q.title)}</h3><p class="askWhy">${esc(q.why)}</p><div class="askBody"></div>
    <div class="askFoot"><button type="button" class="linkBtn askSkip">Skip</button><button type="button" class="linkBtn askStop">Don't ask me these</button></div>`;
  renderQuestion(q, $(".askBody", card), () => thanks(card));
  $(".askClose", card).onclick = () => card.remove();
  $(".askSkip", card).onclick = () => { profile.answers[`${q.id}Skipped`] = Date.now(); save(); card.remove(); };
  $(".askStop", card).onclick = () => { profile.meta.noAsk = true; save(); card.innerHTML = `<p class="askWhy">Got it. You can still fill these in any time under Settings, Your profile.</p>`; setTimeout(() => card.remove(), 4000); };
}

function thanks(card) {
  const more = nextQuestion(profile);
  card.innerHTML = `<p class="askThanks">Saved. Your next cards will use this.</p>
    <div class="askRow end">${more ? `<button type="button" class="askMore">Another question</button>` : ""}<button type="button" class="primary askOk">Done</button></div>`;
  $(".askOk", card).onclick = () => { card.remove(); maybeAskAccount(); };
  if (more) $(".askMore", card).onclick = () => askNext();
  if (!more) setTimeout(() => { if (card.isConnected) { card.remove(); maybeAskAccount(); } }, 6000);
}

// Once the profile has a couple of answers, offer (once) to keep it on all devices.
function maybeAskAccount(force = false) {
  if (!account.accountsEnabled() || account.signedInEmail() || profile.meta.asked.account || profile.meta.noAsk) return;
  const answered = QUESTIONS.filter((x) => isAnswered(profile, x.id)).length;
  if (answered < 2 && !force) return;
  profile.meta.asked.account = Date.now(); save({ touch: false });
  const card = askCard();
  card.innerHTML = `<div class="askHead"><span class="eyebrow">Optional</span><button type="button" class="iconBtn askClose" aria-label="Close">✕</button></div>
    <h3>Keep your profile on all your devices?</h3><p class="askWhy">Sign in with your email to use the same profile on your iPad, iPhone and Mac. Conversations are never saved.</p>
    <div class="askBody"></div>`;
  renderSignIn($(".askBody", card), () => card.remove());
  $(".askClose", card).onclick = () => card.remove();
}

// ---------- sign in (email code) ----------
function renderSignIn(host, onDone = () => {}) {
  const email = account.signedInEmail();
  if (email) {
    host.innerHTML = `<p class="askWhy">Signed in as <b>${esc(email)}</b>. Your profile syncs across devices.</p>
      <div class="askRow"><button type="button" class="signOut">Sign out</button><span class="adminLink"></span></div>`;
    $(".signOut", host).onclick = async () => { await account.signOut(); renderSignIn(host, onDone); };
    account.api("me").then((d) => { if (d.admin) $(".adminLink", host).innerHTML = `<a href="/admin.html">Usage by person</a>`; }).catch(() => {});
    return;
  }
  host.innerHTML = `<div class="askRow"><input class="askInput signEmail" type="email" inputmode="email" autocomplete="email" placeholder="you@example.com"><button type="button" class="primary sendCode">Email me a code</button></div>
    <p class="askNote" hidden></p>`;
  const note = $(".askNote", host);
  const say = (t, bad) => { note.hidden = false; note.textContent = t; note.classList.toggle("bad", !!bad); };
  const send = async () => {
    const em = $(".signEmail", host).value.trim();
    if (!/^\S+@\S+\.\S+$/.test(em)) return say("Enter your email address.", true);
    $(".sendCode", host).disabled = true;
    try {
      await account.sendCode(em);
      host.innerHTML = `<p class="askWhy">We emailed a 6-digit code to <b>${esc(em)}</b>. Enter it here, or tap the link in the email.</p>
        <div class="askRow"><input class="askInput signCode" inputmode="numeric" autocomplete="one-time-code" maxlength="8" placeholder="123456"><button type="button" class="primary verify">Sign in</button></div>
        <p class="askNote" hidden></p><button type="button" class="linkBtn back">Use a different email</button>`;
      const note2 = $(".askNote", host);
      $(".back", host).onclick = () => renderSignIn(host, onDone);
      const verify = async () => {
        $(".verify", host).disabled = true;
        try { await account.verifyCode(em, $(".signCode", host).value); await afterSignIn(); renderSignIn(host, onDone); onDone(); }
        catch (e) { note2.hidden = false; note2.classList.add("bad"); note2.textContent = e.message; $(".verify", host).disabled = false; }
      };
      $(".verify", host).onclick = verify;
      $(".signCode", host).onkeydown = (e) => { if (e.key === "Enter") verify(); };
      $(".signCode", host).focus();
    } catch (e) { say(e.message, true); $(".sendCode", host).disabled = false; }
  };
  $(".sendCode", host).onclick = send;
  $(".signEmail", host).onkeydown = (e) => { if (e.key === "Enter") send(); };
}

// ---------- sync ----------
let pushTimer = null;
function schedulePush() {
  if (!account.signedInEmail()) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(push, 5000);
}
async function push() {
  if (!account.signedInEmail()) return;
  try { await account.api("profile", { method: "PUT", body: { profile: { ...profile, about: about(), aboutAt: Number(localStorage.getItem("ai.profileAt")) || 0 } } }); }
  catch (e) { console.warn("Profile sync failed:", e.message); }
}
function mergeRemote(remote) {
  if (!remote) return;
  profile = mergeProfiles(profile, remote);
  const localAt = Number(localStorage.getItem("ai.profileAt")) || 0;
  if (remote.about && (!about() || (remote.aboutAt || 0) > localAt)) {
    localStorage.setItem("ai.profile", remote.about);
    localStorage.setItem("ai.profileAt", String(remote.aboutAt || Date.now()));
  }
  if (profile.answers.density) localStorage.setItem("ai.level", profile.answers.density);
  save({ touch: false });
}
async function afterSignIn() {
  const d = await account.api("link", { method: "POST", body: { deviceId: account.deviceId() } });
  mergeRemote(d.profile);
  await push();
}

// ---------- "Your profile" dialog (from Settings) ----------
function answerLabel(q) {
  const v = profile.answers[q.id];
  if (!isAnswered(profile, q.id)) return "Not set";
  if (q.id === "field") return [FIELDS.find((f) => f.key === v)?.label, profile.answers.fieldOther].filter(Boolean).join(": ") || v;
  if (q.id === "uses") return v.map((k) => USES.find((u) => u.key === k)?.label).filter(Boolean).join(", ");
  if (q.id === "density") return DENSITY.find((d) => d.key === v)?.label || v;
  if (q.id === "location" && v === "none") return "Not used";
  return v;
}

export function openProfile() {
  let dlg = $("#profileDlg");
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.id = "profileDlg";
    document.body.append(dlg);
  }
  const learned = engagementSummary(profile.stats);
  dlg.innerHTML = `<h2>Your profile</h2>
    <p class="muted">Used to tailor what gets looked up and how it's framed. Stored on this device${account.signedInEmail() ? " and in your account" : ""}. Conversations are never saved.</p>
    <div class="profList">${QUESTIONS.map((q) => `<div class="profItem" data-q="${q.id}"><div class="profTop"><span>${esc(q.title)}</span><button type="button" class="linkBtn edit">${isAnswered(profile, q.id) ? "Change" : "Answer"}</button></div><div class="profVal">${esc(answerLabel(q))}</div><div class="askBody" hidden></div></div>`).join("")}</div>
    <div class="profItem"><div class="profTop"><span>What it has learned from your taps</span></div><div class="profVal">${esc(learned || "Not enough yet. It learns from which cards you open, expand or mark useful.")}</div></div>
    <label class="profCheck"><input type="checkbox" class="askToggle" ${profile.meta.noAsk ? "" : "checked"}> Ask me a quick question now and then</label>
    ${account.accountsEnabled() ? `<h3 class="profSub">Account</h3><div class="accountBox"></div>` : ""}
    <div class="row"><button type="button" class="resetProf">Reset profile</button><button type="button" class="primary closeProf">Done</button></div>`;
  dlg.querySelectorAll(".profItem[data-q]").forEach((item) => {
    const q = QUESTIONS.find((x) => x.id === item.dataset.q);
    $(".edit", item).onclick = () => {
      const body = $(".askBody", item);
      body.hidden = !body.hidden;
      if (!body.hidden) renderQuestion(q, body, () => { body.hidden = true; $(".profVal", item).textContent = answerLabel(q); $(".edit", item).textContent = "Change"; });
    };
  });
  $(".askToggle", dlg).onchange = (e) => { profile.meta.noAsk = !e.target.checked; save(); };
  $(".closeProf", dlg).onclick = () => dlg.close();
  $(".resetProf", dlg).onclick = () => {
    if (!confirm("Clear your answers and what it has learned?")) return;
    profile = emptyProfile(); save(); openProfile();
  };
  const box = $(".accountBox", dlg);
  if (box) renderSignIn(box);
  if (!dlg.open) dlg.showModal();
}

// ---------- start-up ----------
function addEntryPoints() {
  // Settings gets a "Your profile" button; the welcome screen gets a gentle invitation.
  const row = $("#settingsForm .row");
  if (row && !$("#profileBtn")) {
    const b = document.createElement("button");
    b.type = "button"; b.id = "profileBtn"; b.className = "profileBtn";
    b.textContent = account.signedInEmail() ? "Your profile and account" : "Your profile";
    b.onclick = () => { $("#settings").close(); openProfile(); };
    row.before(b);
  }
  const lede = $("#empty .lede");
  if (lede && !$("#personalize") && nextQuestion(profile)) {
    const p = document.createElement("p");
    p.id = "personalize"; p.className = "personalize";
    p.innerHTML = `<button type="button" class="linkBtn">Tailor it to you</button> <span>Optional, about 30 seconds.</span>`;
    $("button", p).onclick = () => { profile.meta.noAsk = false; p.remove(); askNext(); };
    lede.after(p);
  }
  $("#settingsForm")?.addEventListener("submit", () => {
    localStorage.setItem("ai.profileAt", String(Date.now()));
    setTimeout(schedulePush, 0);
  });
}

async function init() {
  watchFeed();
  // Keep the login token fresh so lookups can use it instead of the access code.
  setInterval(() => { if (account.signedInEmail()) account.accessToken(); }, 10 * 60e3);
  if (account.signedInEmail()) account.accessToken();
  const fromLink = account.takeTokensFromLink();
  await account.loadConfig();
  addEntryPoints();
  account.onChange(() => { const b = $("#profileBtn"); if (b) b.textContent = account.signedInEmail() ? "Your profile and account" : "Your profile"; });
  if (account.signedInEmail()) {
    try {
      if (fromLink) await afterSignIn();
      else mergeRemote((await account.api("profile")).profile);
    } catch (e) { console.warn("Profile sync failed:", e.message); }
  }
}

// Load the styles for these pieces, then start once the page is ready.
const css = document.createElement("link");
css.rel = "stylesheet"; css.href = "/profile.css";
document.head.append(css);
init();
