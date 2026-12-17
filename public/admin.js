// Usage dashboard for admins (emails listed in ADMIN_EMAILS). Numbers only.
import * as account from "./account.js";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (v) => (v == null ? "–" : "$" + Number(v).toFixed(2));
const hours = (m) => (Number(m || 0) / 60).toFixed(1);

function table(cols, rows) {
  return `<table><thead><tr>${cols.map((c) => `<th>${c[0]}</th>`).join("")}</tr></thead><tbody>${
    rows.map((r) => `<tr>${cols.map((c) => `<td>${esc(c[1](r))}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="${cols.length}">No usage yet</td></tr>`
  }</tbody></table>`;
}

async function main() {
  await account.loadConfig();
  if (!account.accountsEnabled()) { $("#note").textContent = "Accounts aren't set up on this server yet (see the README)."; return; }
  if (!account.signedInEmail()) { $("#note").innerHTML = `Sign in first: open <a href="/">Context Chief</a>, then Settings, Your profile.`; return; }
  try {
    const { people, daily } = await account.api("usage");
    $("#note").textContent = "Estimated cost = models and search as billed per call, plus transcription at $0.0048 a minute. Devices not signed in show as \"device\" plus a short id.";
    $("#people").innerHTML = table([
      ["Person", (r) => r.person], ["Sessions", (r) => r.sessions], ["Listening hrs", (r) => hours(r.listen_minutes)],
      ["Lookups", (r) => r.lookups], ["Go deeper", (r) => r.deeper_lookups], ["Est. cost", (r) => money(r.est_cost_usd)],
      ["Cost / listening hr", (r) => money(r.cost_per_listening_hour)], ["Days active", (r) => r.active_days], ["Last active", (r) => r.last_day],
    ], people || []);
    $("#daily").innerHTML = table([
      ["Day", (r) => r.day], ["Person", (r) => r.person], ["Sessions", (r) => r.sessions], ["Listening min", (r) => Number(r.listen_minutes).toFixed(0)],
      ["Lookups", (r) => r.lookups], ["Est. cost", (r) => money(r.est_cost_usd)],
    ], daily || []);
  } catch (e) { $("#note").textContent = e.message; }
}
main();
