// Ambient Intern: Listen mode.
// Mic audio streams straight to Deepgram (short-lived token); each finished
// phrase goes to /api/spot, and each spotted name to /api/research.
// The transcript exists only in this tab's memory and is wiped after 10 minutes.

import { recommend, whyRecommended, toPlainText, toHtml, sessionTitle } from "./session-export.js";

const $ = (s) => document.querySelector(s);
const store = {
  get code() { return localStorage.getItem("ai.code") || ""; },
  set code(v) { localStorage.setItem("ai.code", v); },
  get profile() { return localStorage.getItem("ai.profile") || ""; },
  set profile(v) { localStorage.setItem("ai.profile", v); },
  get keyterms() { return localStorage.getItem("ai.keyterms") || ""; },
  set keyterms(v) { localStorage.setItem("ai.keyterms", v); },
  // Ratings keep metadata only: name, type, verdict. Never transcript text.
  get ratings() { try { return JSON.parse(localStorage.getItem("ai.ratings") || "[]"); } catch { return []; } },
  set ratings(v) { localStorage.setItem("ai.ratings", JSON.stringify(v.slice(-500))); },
};

const WIPE_AFTER_MS = 10 * 60 * 1000;
const CONTEXT_MS = 90 * 1000;
const STT_PER_MIN = 0.0048; // Deepgram Nova-3 streaming

let finals = [];            // [{t, text}] in memory only
const known = new Map();    // lowercased name -> card element (this session)
let costTotal = 0;
let listening = false, ws = null, audio = null, sttStart = 0, sttMinutes = 0;
let cardSeq = 0;

// ---------- helpers ----------
function addCost(c) { costTotal += c || 0; renderCost(); }
function renderCost() {
  const live = listening ? (Date.now() - sttStart) / 60000 : 0;
  const mins = sttMinutes + live;
  $("#cost").textContent = "$" + (costTotal + mins * STT_PER_MIN).toFixed(3) + (mins >= 0.1 ? ` · ${mins < 10 ? mins.toFixed(1) : Math.round(mins)} min` : "");
  $("#cost").title = `Spent this session (since the page was opened), including ${mins.toFixed(1)} minutes of transcription`;
}
setInterval(renderCost, 5000);

function setStatus(text, live = false) {
  const el = $("#status"); el.textContent = text; el.classList.toggle("live", live);
}
function headers() {
  return { "content-type": "application/json", "x-access-code": store.code };
}
function contextText() {
  const cut = Date.now() - CONTEXT_MS;
  return finals.filter((f) => f.t >= cut).map((f) => f.text).join(" ");
}
function profileText() {
  const r = store.ratings;
  const bad = r.filter((x) => x.v === "bad").slice(-30).map((x) => `${x.name} (${x.type})`);
  const good = r.filter((x) => x.v === "good").slice(-30).map((x) => `${x.name} (${x.type})`);
  return [store.profile,
    good.length ? `Found useful before: ${good.join(", ")}` : "",
    bad.length ? `Marked irrelevant before: ${bad.join(", ")}` : ""].filter(Boolean).join("\n");
}
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

// Small, safe markdown: paragraphs, "- " bullets, **bold**, [n] citations.
function renderText(text, sources) {
  const cite = (s) => s.replace(/\[(\d+)\]/g, (m, n) => {
    const src = sources[Number(n) - 1];
    return src ? `<a href="${esc(src.url)}" target="_blank" rel="noopener">[${n}]</a>` : m;
  });
  const fmt = (s) => cite(esc(s)).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  let html = "", inList = false;
  for (const line of text.split("\n")) {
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

async function streamNdjson(url, body, onMsg) {
  const r = await fetch(url, { method: "POST", headers: headers(), body: JSON.stringify(body) });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error(e.error || `HTTP ${r.status}`);
  }
  const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (line.trim()) onMsg(JSON.parse(line));
    }
  }
}

// ---------- transcript ----------
function addFinal(text) {
  finals.push({ t: Date.now(), text });
  wipeOld();
  renderTranscript("");
}
function wipeOld() {
  const cut = Date.now() - WIPE_AFTER_MS;
  finals = finals.filter((f) => f.t >= cut);
}
setInterval(wipeOld, 30000);
function renderTranscript(interim) {
  const recent = finals.slice(-3).map((f) => `<div>${esc(f.text)}</div>`).join("");
  $("#transcript").innerHTML = recent + (interim ? `<div class="interim">${esc(interim)}</div>` : "");
}

// ---------- spotting and research ----------
let spotChain = Promise.resolve();
function handleSegment(segment, spokenAt) {
  // Run spot calls one after another so "known" stays accurate.
  spotChain = spotChain.then(() => spot(segment, spokenAt)).catch((e) => showError(e));
}

async function spot(segment, spokenAt) {
  const r = await fetch("/api/spot", {
    method: "POST", headers: headers(),
    body: JSON.stringify({
      segment, context: contextText(), profile: profileText(),
      known: [...known.keys(), ...store.ratings.filter((x) => x.v === "bad").map((x) => x.name.toLowerCase())],
    }),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  addCost(data.cost);
  for (const ent of data.entities) {
    const key = ent.name.toLowerCase();
    if (known.has(key)) continue;
    const card = makeCard(ent, spokenAt);
    known.set(key, card);
    research(ent, card, spokenAt);
  }
  for (const q of data.questions || []) {
    const key = q.question.toLowerCase();
    if (known.has(key)) continue;
    const ent = { name: q.question, type: "question", query: q.query };
    const card = makeCard(ent, spokenAt);
    card.classList.add("answer");
    card.querySelector(".type").textContent = "answer";
    known.set(key, card);
    research(ent, card, spokenAt);
  }
}

function makeCard(ent, spokenAt) {
  $("#empty")?.remove();
  const node = $("#cardTpl").content.firstElementChild.cloneNode(true);
  node.querySelector(".type").textContent = ent.type;
  node.querySelector(".name").textContent = ent.name;
  node.querySelector(".timing").textContent = `on screen ${((Date.now() - spokenAt) / 1000).toFixed(1)}s`;
  node._ent = ent; node._born = Date.now(); node._sources = [];
  node._id = ++cardSeq; node._at = Date.now(); node._state = "pending"; node._text = ""; node._more = ""; node._moreSources = [];
  node.querySelector(".moreBtn").onclick = () => more(node);
  node.querySelector(".goodBtn").onclick = (e) => { rate(node._ent, "good"); node._useful = true; e.target.classList.add("on"); };
  node.querySelector(".badBtn").onclick = () => { rate(node._ent, "bad"); node.remove(); updateSaveBtn(); };
  $("#feed").prepend(node);
  updateSaveBtn();
  return node;
}

async function research(ent, card, spokenAt) {
  let text = "";
  const body = card.querySelector(".body");
  try {
    await streamNdjson("/api/research", { ...ent, context: contextText(), profile: profileText() }, (m) => {
      if (m.stage === "renamed") {
        renameCard(card, m.name, m.heard);
      } else if (m.stage === "sources") {
        card._sources = m.sources;
        renderSources(card);
      } else if (m.stage === "delta") {
        if (!text) card.querySelector(".timing").textContent += ` · facts ${((Date.now() - spokenAt) / 1000).toFixed(1)}s`;
        text += m.text;
        card._text = text;
        body.innerHTML = renderText(text, card._sources);
      } else if (m.stage === "done") {
        addCost(m.cost);
      } else if (m.stage === "error") {
        addCost(m.cost);
        card._state = "error";
        body.innerHTML = `<span class="error">${esc(m.error)}</span>`;
      }
    });
    if (card._state === "pending") card._state = text ? "done" : "error";
  } catch (e) {
    card._state = "error";
    body.innerHTML = `<span class="error">${esc(e.message)}</span>`;
  }
}

// The name was misheard; show the corrected spelling and teach transcription to expect it.
function renameCard(card, name, heard) {
  card._ent = { ...card._ent, name, query: name };
  card.querySelector(".name").textContent = name;
  const note = document.createElement("div");
  note.className = "heardAs";
  note.style.cssText = "font-size:12px;color:var(--muted);margin-top:2px";
  note.textContent = `Heard as "${heard}"`;
  card._heard = heard;
  card.querySelector(".cardHead").after(note);
  known.set(name.toLowerCase(), card);
  const terms = store.keyterms.split(",").map((t) => t.trim()).filter(Boolean);
  if (!terms.some((t) => t.toLowerCase() === name.toLowerCase())) store.keyterms = [...terms, name].slice(-50).join(", ");
}

async function more(card) {
  const btn = card.querySelector(".moreBtn"); btn.disabled = true;
  const out = card.querySelector(".more"); out.innerHTML = `<span class="muted">Digging deeper…</span>`;
  card._born = Date.now(); card.classList.remove("old");
  let text = "", sources = [];
  try {
    await streamNdjson("/api/more", { ...card._ent, context: contextText(), profile: profileText() }, (m) => {
      if (m.stage === "sources") sources = m.sources;
      else if (m.stage === "delta") { text += m.text; card._more = text; out.innerHTML = renderText(text, sources); }
      else if (m.stage === "done") addCost(m.cost);
      else if (m.stage === "error") { addCost(m.cost); out.innerHTML = `<span class="error">${esc(m.error)}</span>`; }
    });
    if (text) card._deeper = true;
    if (sources.length) { card._firstSources ??= card._sources; card._moreSources = sources; card._sources = sources; renderSources(card); }
  } catch (e) { out.innerHTML = `<span class="error">${esc(e.message)}</span>`; }
}

function renderSources(card) {
  card.querySelector(".sources").innerHTML = card._sources.slice(0, 6)
    .map((s, i) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">[${i + 1}] ${esc(new URL(s.url).hostname.replace(/^www\./, ""))}</a>`)
    .join(" · ");
}

function rate(ent, v) {
  store.ratings = [...store.ratings, { name: ent.name, type: ent.type, v, at: Date.now() }];
}

// Older items fade but stay scrollable.
setInterval(() => {
  for (const c of document.querySelectorAll(".card")) {
    if (Date.now() - c._born > 3 * 60 * 1000) c.classList.add("old");
  }
}, 15000);

function showError(e) {
  setStatus("Error");
  const div = document.createElement("div");
  div.className = "card error";
  div.textContent = e.message || String(e);
  $("#feed").prepend(div);
  setTimeout(() => div.remove(), 30000);
}

// ---------- audio: mic -> 16 kHz PCM -> Deepgram ----------
const WORKLET = `
class Down extends AudioWorkletProcessor {
  constructor() { super(); this.buf = []; this.ratio = sampleRate / 16000; this.pos = 0; }
  process(inputs) {
    const ch = inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.pos += 1;
      if (this.pos >= this.ratio) { this.pos -= this.ratio; this.buf.push(ch[i]); }
    }
    if (this.buf.length >= 1600) { // 100 ms chunks
      const out = new Int16Array(this.buf.length);
      for (let i = 0; i < this.buf.length; i++) { const s = Math.max(-1, Math.min(1, this.buf[i])); out[i] = s < 0 ? s * 0x8000 : s * 0x7fff; }
      this.port.postMessage(out.buffer, [out.buffer]);
      this.buf = [];
    }
    return true;
  }
}
registerProcessor("down", Down);`;

async function getToken() {
  const r = await fetch("/api/token", { headers: headers() });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(data.error || `HTTP ${r.status}`);
    err.code = data.code || (r.status === 401 ? "access_code" : "");
    throw err;
  }
  return data.token;
}

function deepgramUrl() {
  const u = new URL("wss://api.deepgram.com/v1/listen");
  const p = { model: "nova-3", encoding: "linear16", sample_rate: "16000", channels: "1", interim_results: "true", smart_format: "true", punctuate: "true", endpointing: "300", utterance_end_ms: "1000" };
  for (const [k, v] of Object.entries(p)) u.searchParams.set(k, v);
  for (const term of store.keyterms.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 50)) u.searchParams.append("keyterm", term);
  return u.toString();
}

async function openSocket() {
  const token = await getToken();
  ws = new WebSocket(deepgramUrl(), ["bearer", token]);
  ws.binaryType = "arraybuffer";
  ws.onopen = () => setStatus("Listening", true);
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type !== "Results") return;
    const text = msg.channel?.alternatives?.[0]?.transcript || "";
    if (!text) return;
    if (msg.is_final) { addFinal(text); handleSegment(text, Date.now()); }
    else renderTranscript(text);
  };
  ws.onclose = () => {
    if (listening) { setStatus("Reconnecting…"); setTimeout(() => listening && openSocket().catch(showError), 1000); }
  };
  ws.onerror = () => {};
}

async function start() {
  if (!store.code && location.hostname !== "localhost") { $("#settings").showModal(); return; }
  if (!navigator.mediaDevices?.getUserMedia) { showMicHelp("Unsupported"); return; }
  listening = true; sttStart = Date.now();
  $("#listenBtn").textContent = "Stop"; setStatus("Starting…");
  // iOS only lets audio start inside the tap itself, so create and resume the
  // audio context before anything that waits.
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const resumed = ctx.resume().catch(() => {});
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    await resumed;
    await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" })));
    const src = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, "down");
    node.port.onmessage = (e) => { if (ws && ws.readyState === 1) ws.send(e.data); };
    src.connect(node);
    audio = { stream, ctx, node };
    await openSocket();
    // Keep the screen awake while listening, where supported.
    try { audio.lock = await navigator.wakeLock?.request("screen"); } catch {}
  } catch (e) {
    ctx.close().catch(() => {});
    stop();
    if (e && e.code && SETUP_HELP[e.code]) showSetupHelp(e.code, e.message);
    else if (e && ["NotAllowedError", "SecurityError", "NotFoundError", "NotReadableError"].includes(e.name)) showMicHelp(e.name);
    else showError(e);
  }
}

function stop() {
  if (listening) sttMinutes += (Date.now() - sttStart) / 60000;
  listening = false;
  $("#listenBtn").textContent = "Start listening"; setStatus("Idle");
  try { ws?.send(JSON.stringify({ type: "CloseStream" })); ws?.close(); } catch {}
  ws = null;
  if (audio) { audio.stream.getTracks().forEach((t) => t.stop()); audio.ctx.close(); audio.lock?.release?.(); audio = null; }
  renderCost();
  // End of a session: nudge toward saving if there's anything worth keeping.
  if (collectNotes().some((n) => n.state === "done")) $("#saveBtn").classList.add("nudge");
}

// ---------- end-of-session save and share ----------
// Everything here runs on the device. Notes are only sent anywhere when the
// person taps Share/Email, Copy or PDF, and then only the ones they ticked.
const EMPTY_HTML = $("#empty").outerHTML;
let picked = new Set();

function collectNotes() {
  // Feed order is newest first; saved notes read oldest first, like minutes.
  return [...document.querySelectorAll("#feed .card")]
    .filter((c) => c._id)
    .map((c) => ({
      id: c._id, type: c._ent.type, name: c._ent.name, heardAs: c._heard || "",
      text: c._text, more: c._more, sources: c._firstSources || c._sources, moreSources: c._moreSources,
      useful: !!c._useful, deeper: !!c._deeper, at: c._at, state: c._state,
    }))
    .sort((a, b) => a.at - b.at);
}

function updateSaveBtn() {
  const n = collectNotes().length;
  $("#saveBtn").hidden = n === 0;
  $("#saveCount").textContent = n ? String(n) : "";
}

function openSave() {
  const notes = collectNotes();
  picked = recommend(notes);
  renderPickList(notes);
  $("#saveStatus").textContent = "";
  $("#clearFeed").textContent = "Clear feed";
  $("#saveBtn").classList.remove("nudge");
  $("#saveDlg").showModal();
}

function renderPickList(notes = collectNotes()) {
  $("#pickList").innerHTML = notes.map((n) => {
    const ok = n.state === "done";
    const why = whyRecommended(n);
    const note = !ok ? (n.state === "pending" ? "Still researching" : "No result") : why;
    return `<li><label class="pick${ok ? "" : " off"}">
      <input type="checkbox" data-id="${n.id}" ${picked.has(n.id) ? "checked" : ""} ${ok ? "" : "disabled"}>
      <span class="pickText"><span class="pickType">${esc(n.type === "question" ? "answer" : n.type)}</span>
      <span class="pickName">${esc(n.name)}</span>
      ${note ? `<span class="pickWhy">${esc(note)}</span>` : ""}</span></label></li>`;
  }).join("");
  updatePickCount(notes);
}

function updatePickCount(notes = collectNotes()) {
  const ready = notes.filter((n) => n.state === "done").length;
  $("#pickCount").textContent = `${picked.size} of ${ready} selected`;
  for (const b of document.querySelectorAll("#saveDlg .exportBtn")) b.disabled = picked.size === 0;
}

function pickedNotes() {
  return collectNotes().filter((n) => picked.has(n.id) && n.state === "done");
}
function exportOpts() { return { includeSources: $("#incSources").checked }; }

async function copyNotes(notes) {
  const text = toPlainText(notes, exportOpts());
  const html = toHtml(notes, exportOpts());
  try {
    // Rich copy keeps headings, bullets and links when pasted into Mail, Notes, Gmail or Word.
    await navigator.clipboard.write([new ClipboardItem({
      "text/plain": new Blob([text], { type: "text/plain" }),
      "text/html": new Blob([html], { type: "text/html" }),
    })]);
  } catch {
    await navigator.clipboard.writeText(text);
  }
}

async function shareNotes() {
  const notes = pickedNotes();
  if (!notes.length) return;
  const text = toPlainText(notes, exportOpts());
  const title = sessionTitle(notes);
  if (navigator.share) {
    try {
      await navigator.share({ title, text });
      $("#saveStatus").textContent = "Shared.";
      return;
    } catch (e) {
      if (e.name === "AbortError") return; // they closed the share sheet
    }
  }
  // No share sheet (most desktop browsers): copy, then open a new email.
  try { await copyNotes(notes); } catch {}
  location.href = `mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(text)}`;
  $("#saveStatus").textContent = "Opening your email app. The notes are also copied, in case the email comes up empty.";
}

function printNotes() {
  const notes = pickedNotes();
  if (!notes.length) return;
  $("#printout").innerHTML = toHtml(notes, exportOpts());
  const prevTitle = document.title;
  document.title = sessionTitle(notes); // becomes the PDF's suggested file name
  $("#saveDlg").close();
  document.body.classList.add("printing");
  // Some browsers (iPad Safari) render the print preview after print() returns,
  // so tidy up on the next tap back in the app rather than on "afterprint".
  const done = () => { document.body.classList.remove("printing"); $("#printout").innerHTML = ""; document.title = prevTitle; };
  setTimeout(() => {
    window.print();
    setTimeout(() => document.addEventListener("pointerdown", done, { once: true }), 300);
  }, 50);
}

function clearFeed() {
  for (const c of document.querySelectorAll("#feed .card")) c.remove();
  known.clear();
  finals = [];
  renderTranscript("");
  if (!$("#empty")) $("#feed").insertAdjacentHTML("afterbegin", EMPTY_HTML);
  updateSaveBtn();
}

$("#saveBtn").onclick = openSave;
$("#saveClose").onclick = () => $("#saveDlg").close();
$("#pickList").onchange = (e) => {
  const id = Number(e.target.dataset.id);
  if (e.target.checked) picked.add(id); else picked.delete(id);
  updatePickCount();
};
$("#pickAll").onclick = () => { picked = new Set(collectNotes().filter((n) => n.state === "done").map((n) => n.id)); renderPickList(); };
$("#pickRec").onclick = () => { picked = recommend(collectNotes()); renderPickList(); };
$("#pickNone").onclick = () => { picked = new Set(); renderPickList(); };
$("#shareBtn").onclick = shareNotes;
$("#copyBtn").onclick = async () => {
  const notes = pickedNotes();
  try { await copyNotes(notes); $("#saveStatus").textContent = `Copied ${notes.length} note${notes.length === 1 ? "" : "s"}. Paste into Mail, Notes or anywhere.`; }
  catch { $("#saveStatus").textContent = "Couldn't copy on this browser. Try Share or PDF."; }
};
$("#pdfBtn").onclick = printNotes;
$("#clearFeed").onclick = (e) => {
  // Two taps, so a stray tap can't wipe the session.
  if (e.target.textContent !== "Tap again to clear") { e.target.textContent = "Tap again to clear"; return; }
  clearFeed();
  $("#saveDlg").close();
};

// ---------- microphone help: a fix-it path tailored to the browser ----------
function detectBrowser() {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const device = /iPad/.test(ua) || (ios && !/iPhone|iPod/.test(ua)) ? "iPad" : "iPhone";
  if (ios) {
    if (/CriOS/.test(ua)) return { os: "ios", device, name: "Chrome" };
    if (/FxiOS/.test(ua)) return { os: "ios", device, name: "Firefox" };
    if (/EdgiOS/.test(ua)) return { os: "ios", device, name: "Edge" };
    if (/GSA\//.test(ua) || /FBAN|FBAV|Instagram|LinkedInApp|Twitter/.test(ua)) return { os: "ios", device, name: "in-app" };
    return { os: "ios", device, name: "Safari" };
  }
  if (/Android/.test(ua)) return { os: "android", name: "Chrome" };
  if (/Edg\//.test(ua)) return { os: "desktop", name: "Edge" };
  if (/Chrome\//.test(ua)) return { os: "desktop", name: "Chrome" };
  if (/Safari\//.test(ua) && /Macintosh/.test(ua)) return { os: "mac", name: "Safari" };
  if (/Firefox\//.test(ua)) return { os: "desktop", name: "Firefox" };
  return { os: "other", name: "your browser" };
}

export function micSteps(b, reason) {
  if (reason === "NotFoundError") return { why: "No microphone was found on this device.", steps: ["Connect or enable a microphone (or AirPods), then tap <b>Try again</b>."], alt: "" };
  if (reason === "NotReadableError") return { why: "Another app is using the microphone right now.", steps: ["Close or end the other call or recording app (FaceTime, Zoom, Voice Memos).", "Come back here and tap <b>Try again</b>."], alt: "" };
  if (reason === "Unsupported" || b.name === "in-app") return {
    why: "This view can't use the microphone. It's probably a browser built into another app.",
    steps: ["Tap <b>Copy link</b> below.", "Open <b>Safari</b>, paste the link in the address bar, and open it.", "Tap <b>Start listening</b> and choose <b>Allow</b>."],
    alt: "", copy: true,
  };
  if (b.os === "ios" && b.name !== "Safari") return {
    steps: [
      `Open the <b>Settings</b> app on your ${b.device}.`,
      `Scroll down and tap <b>Apps</b>, then <b>${b.name}</b> (on older iOS, ${b.name} is listed directly in Settings).`,
      "Turn <b>Microphone</b> on.",
      `Come back to ${b.name}, <b>reload this page</b>, tap <b>Start listening</b>, and choose <b>Allow</b>.`,
    ],
    alt: `Still blocked? Safari handles the microphone most reliably on ${b.device}: tap Copy link, then open it in Safari.`,
    copy: true,
  };
  if (b.os === "ios") return {
    steps: [
      "Tap the <b>page settings</b> button at the left of the address bar (it looks like <b>aA</b> or a small icon).",
      "Tap <b>Website Settings</b>, then set <b>Microphone</b> to <b>Allow</b> (or Ask).",
      "Tap <b>Try again</b> below.",
    ],
    alt: `If Microphone is missing or greyed out: open the Settings app > Apps > Safari > Microphone and set it to Ask or Allow. Also check Settings > Screen Time > Content & Privacy Restrictions > Microphone.`,
  };
  if (b.os === "mac") return {
    steps: ["In the menu bar choose <b>Safari > Settings for This Website</b>.", "Set <b>Microphone</b> to <b>Allow</b>.", "Tap <b>Try again</b>."],
    alt: "If it still fails: Apple menu > System Settings > Privacy & Security > Microphone, and turn on Safari.",
  };
  if (b.os === "android") return {
    steps: ["Tap the <b>icon left of the address</b> (tune or lock icon), then <b>Permissions</b>.", "Turn <b>Microphone</b> on.", "Tap <b>Try again</b>."],
    alt: "If that's already on: Android Settings > Apps > Chrome > Permissions > Microphone > Allow.",
  };
  return {
    steps: [`Click the <b>icon left of the address</b> in ${b.name} (tune or lock icon).`, "Set <b>Microphone</b> to <b>Allow</b>.", "Click <b>Try again</b> (reload the page if it still fails)."],
    alt: "On a Mac, also check System Settings > Privacy & Security > Microphone and make sure your browser is turned on.",
  };
}

// Setup problems the person can fix themselves, in plain English.
const VERCEL_ENV = "https://vercel.com/jeff-liaws-projects/ambient-intern-et7e/settings/environment-variables";
const VERCEL_DEPLOYS = "https://vercel.com/jeff-liaws-projects/ambient-intern-et7e/deployments";
const newKeySteps = (why) => ({
  title: "Transcription needs a new Deepgram key",
  why,
  steps: [
    `Sign in at <a href="https://console.deepgram.com" target="_blank" rel="noopener">console.deepgram.com</a> and open <b>API Keys</b>.`,
    "Click <b>Create a New API Key</b>. Give it any name, and under permissions choose <b>Member</b> (not Default). Copy the key.",
    `In <a href="${VERCEL_ENV}" target="_blank" rel="noopener">Vercel environment variables</a>, edit <b>DEEPGRAM_API_KEY</b> and paste the new key. Save.`,
    `Open <a href="${VERCEL_DEPLOYS}" target="_blank" rel="noopener">Deployments</a>, tap the <b>⋯</b> menu on the top one, and choose <b>Redeploy</b>. Wait about a minute.`,
    "Come back here and tap <b>Try again</b>.",
  ],
  alt: "Typing still works in the meantime: tap Type instead.",
});
const SETUP_HELP = {
  deepgram_forbidden: newKeySteps("Deepgram rejected the key: it doesn't have permission to start live transcription. Keys with the Default permission can't; a Member key can."),
  deepgram_unauthorized: newKeySteps("Deepgram didn't recognize the key. It may have been mistyped, deleted or expired."),
  deepgram_missing: newKeySteps("No Deepgram key is set up for this app yet."),
  deepgram_error: { title: "Transcription service didn't respond", why: "Deepgram returned an unexpected error. This is usually temporary.", steps: ["Wait a few seconds and tap <b>Try again</b>.", `If it keeps failing, check <a href="https://status.deepgram.com" target="_blank" rel="noopener">Deepgram's status page</a>.`], alt: "" },
  access_code: { title: "Passphrase needed", why: "The app didn't accept the passphrase saved on this device.", steps: ["Tap <b>Type instead</b>, then <b>Settings</b> at the top.", "Re-enter the passphrase you set as <b>ACCESS_CODE</b> in Vercel, and tap Save.", "Tap <b>Start listening</b> again."], alt: "" },
};

function showSetupHelp(code, detail) {
  const h = SETUP_HELP[code];
  $("#helpTitle").textContent = h.title;
  $("#micWhy").textContent = h.why;
  $("#micSteps").innerHTML = h.steps.map((x) => `<li>${x}</li>`).join("");
  $("#micAlt").textContent = [h.alt, detail ? `(Details: ${detail})` : ""].filter(Boolean).join(" ");
  $("#micCopy").hidden = true;
  setStatus("Setup needed");
  if (!$("#micHelp").open) $("#micHelp").showModal();
}

function showMicHelp(reason) {
  const b = detectBrowser();
  const help = micSteps(b, reason);
  $("#helpTitle").textContent = "Let's turn on the microphone";
  $("#micWhy").textContent = help.why || "Your browser blocked microphone access, so Listen mode can't hear anything yet. This takes about 30 seconds to fix.";
  $("#micSteps").innerHTML = help.steps.map((x) => `<li>${x}</li>`).join("");
  $("#micAlt").textContent = help.alt || "";
  $("#micCopy").hidden = !help.copy;
  setStatus("Mic blocked");
  if (!$("#micHelp").open) $("#micHelp").showModal();
}
$("#micRetry").onclick = () => { $("#micHelp").close(); start(); };
$("#micType").onclick = () => { $("#micHelp").close(); setStatus("Idle"); $("#typeInput").focus(); };
$("#micCopy").onclick = async () => {
  try { await navigator.clipboard.writeText(location.href); $("#micCopy").textContent = "Copied"; }
  catch { prompt("Copy this link:", location.href); }
};

// ---------- UI wiring ----------
$("#listenBtn").onclick = () => (listening ? stop() : start());
$("#typeForm").onsubmit = (e) => {
  e.preventDefault();
  const v = $("#typeInput").value.trim();
  if (!v) return;
  $("#typeInput").value = "";
  addFinal(v);
  handleSegment(v, Date.now());
};
$("#settingsBtn").onclick = () => {
  $("#accessCode").value = store.code; $("#profile").value = store.profile; $("#keyterms").value = store.keyterms;
  const r = store.ratings;
  $("#feedbackSummary").textContent = `${r.filter((x) => x.v === "good").length} marked useful, ${r.filter((x) => x.v === "bad").length} marked irrelevant (names and types only).`;
  $("#settings").showModal();
};
$("#settingsForm").onsubmit = () => {
  store.code = $("#accessCode").value.trim(); store.profile = $("#profile").value.trim(); store.keyterms = $("#keyterms").value.trim();
};
$("#clearFeedback").onclick = () => { store.ratings = []; $("#feedbackSummary").textContent = "Ratings cleared."; };
document.addEventListener("visibilitychange", () => { if (document.hidden && listening) setStatus("Paused in background"); else if (listening) setStatus("Listening", true); });

// Expose for tests.
window.__intern = { renderText, handleSegment, micSteps, showMicHelp, collectNotes, makeCard, openSave };
