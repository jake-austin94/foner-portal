// The homeowner's page: see a quote, accept it, pay the deposit or invoice. No login; the link is the key.
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";

const box = document.getElementById("q");
const token = () => location.hash.slice(1);
const justPaid = new URLSearchParams(location.search).has("paid");
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (p) => "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 });
const day = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "Europe/London" });

async function call(action) {
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/quotes`, { method: "POST", headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY }, body: JSON.stringify({ action, token: token() }) });
  } catch { throw new Error("No connection. Check your signal and try again."); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || "Something went wrong. Try again in a minute.");
  return body;
}

function draw(d, confirming = false) {
  const invoice = ["invoiced", "paid"].includes(d.status);
  document.title = `${invoice ? "Invoice" : "Quote"} ${d.number} from ${d.business}`;
  const row = (k, v, cls = "") => `<div class="${cls}"><dt>${k}</dt><dd>${v}</dd></div>`;
  const rows = `<dl class="doc-lines">${d.lines.map((l) => row(esc(l.d), money(l.p))).join("")}${row("Total", money(d.total), "t")}${d.paid ? row("Paid so far", money(d.paid)) : ""}</dl>`;
  const tag = (t, c) => `<div><span class="chip st-${c}">${t}</span></div>`;
  const payBox = () => `<p class="big">${money(d.due)}</p>
    ${confirming ? `<p>Thanks. Your payment is being confirmed, which can take a minute.</p>` : `
    ${d.card ? `<button class="btn primary" data-a="pay">Pay by card</button>` : ""}
    ${d.bank ? `<div class="bank"><strong>${d.card ? "Or pay" : "Pay"} by bank transfer</strong><br>${esc(d.bank.name)}<br>Sort code ${esc(d.bank.sort.replace(/(..)(..)(..)/, "$1-$2-$3"))}<br>Account ${esc(d.bank.account)}<br>Reference ${d.number}</div>` : ""}
    ${!d.card && !d.bank ? `<p>${esc(d.business)} will tell you how to pay.</p>` : ""}`}`;
  let html;
  if (d.status === "sent") {
    html = `<h1>Your quote${d.name ? `, ${esc(d.name.split(/\s+/)[0])}` : ""}</h1>${rows}${d.note ? `<p class="note">${esc(d.note)}</p>` : ""}
      ${d.deposit ? `<p><strong>${money(d.deposit)} deposit to book.</strong> The other ${money(d.total - d.deposit)} is due after the work.</p>` : ""}
      ${d.expired ? `<p>This quote ran out on ${day(d.expires_on)}. Ask ${esc(d.business)} for a new one.</p>`
        : `<button class="btn primary" data-a="accept">Accept quote</button><button class="btn" data-a="decline">No thanks</button><p class="muted small">Valid until ${day(d.expires_on)}.</p>`}`;
  } else if (d.status === "accepted") {
    html = d.due ? `${tag("Quote accepted", "won")}<h1>Pay the deposit to book</h1>${payBox()}` : `${tag("Quote accepted", "won")}<h1>Thank you</h1><p>${esc(d.business)} will be in touch about your date.</p>`;
    html += rows;
  } else if (d.status === "declined") html = `<h1>Thanks for letting us know</h1><p>If you change your mind, get in touch with ${esc(d.business)}.</p>`;
  else if (d.status === "invoiced") html = `<h1>Your invoice</h1><p class="muted">Due ${day(d.due_on)}</p>${rows}${payBox()}`;
  else html = `${tag("Paid in full", "won")}<h1>All paid, thank you</h1>${rows}`;
  box.innerHTML = `<div class="top"><strong>${esc(d.business)}</strong>${d.phone ? `<a href="tel:${esc(String(d.phone).replace(/[^\d+]/g, ""))}">${esc(d.phone)}</a>` : ""}</div>
    <p class="muted small" style="margin-bottom:8px">${invoice ? "Invoice" : "Quote"} ${d.number}</p><div class="card">${html}<p class="msg" role="alert" hidden></p></div>`;
}

box.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-a]");
  if (!b) return;
  box.querySelectorAll("button").forEach((x) => (x.disabled = true));
  try {
    const r = await call(b.dataset.a);
    if (b.dataset.a === "pay") location.href = r.url; else draw(r);
  } catch (err) {
    const m = box.querySelector(".msg"); m.textContent = err.message; m.hidden = false;
    box.querySelectorAll("button").forEach((x) => (x.disabled = false));
  }
});

async function open() {
  try {
    let d = await call("view");
    // Back from Stripe: the payment can take a few seconds to reach us.
    if (justPaid && d.due > 0) {
      draw(d, true);
      const before = d.paid;
      for (let i = 0; i < 8 && d.paid === before && d.due > 0; i++) { await new Promise((r) => setTimeout(r, 2000)); d = await call("view"); }
      draw(d, d.paid === before && d.due > 0);
    } else draw(d);
  } catch (err) { box.innerHTML = `<div class="card"><h1>Can't open this</h1><p>${esc(err.message)}</p></div>`; }
}
window.addEventListener("hashchange", open);
open();
