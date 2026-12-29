// The rules for quotes and invoices: no database or network, so it can be tested on its own.
// All money is whole pence.

export const DEPOSITS = [0, 10, 20, 50];
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const money = (p) => "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 });
export const isEmail = (s) => /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(s) && s.length <= 200;

/** Checks what the app sent. Returns { lines, total } or { error }.
 * @param {any} raw */
export function cleanLines(raw) {
  if (!Array.isArray(raw) || !raw.length) return { error: "Add at least one item." };
  if (raw.length > 30) return { error: "That's too many items. Keep it to 30." };
  const lines = [];
  for (const l of raw) {
    const d = String(l?.d ?? "").trim().slice(0, 200);
    const p = l?.p;
    if (!d) return { error: "Give every item a name." };
    if (!Number.isInteger(p) || p < 0) return { error: "Give every item a price." };
    lines.push({ d, p });
  }
  const total = lines.reduce((a, l) => a + l.p, 0);
  if (total < 100) return { error: "The total must be at least £1." };
  if (total > 10000000) return { error: "The total is over £100,000. Check the prices." };
  return { lines, total };
}

export const depositFor = (total, pct) => Math.round((total * pct) / 100);

/** What the homeowner should pay now, in pence.
 * @param {any} doc @param {number} paid */
export function dueNow(doc, paid) {
  if (doc.status === "accepted") return Math.max(0, doc.deposit - paid);
  if (doc.status === "invoiced") return Math.max(0, doc.total - paid);
  return 0;
}

/** @param {any[]} payments */
export const paidSum = (payments) => (payments || []).reduce((a, p) => a + p.amount - p.refunded, 0);

/** UK mobile to +44 form, or null: only mobiles get texts. @param {string} s */
export function ukMobile(s) {
  let d = String(s || "").replace(/\D/g, "");
  if (d.startsWith("0044")) d = d.slice(2);
  if (d.startsWith("07") && d.length === 11) d = "44" + d.slice(1);
  return /^447\d{9}$/.test(d) ? "+" + d : null;
}

/** What a Stripe event from a cleaner's own account means. @param {any} event */
export function planPayment(event) {
  const o = event?.data?.object;
  if (!o || !event.account) return { kind: "ignore" };
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    if (o.mode !== "payment" || o.payment_status !== "paid" || !o.metadata?.foner_doc || o.currency !== "gbp") return { kind: "ignore" };
    return { kind: "paid", docId: o.metadata.foner_doc, session: o.id, intent: typeof o.payment_intent === "string" ? o.payment_intent : o.payment_intent?.id ?? null, amount: o.amount_total };
  }
  if (event.type === "charge.refunded") {
    const intent = typeof o.payment_intent === "string" ? o.payment_intent : o.payment_intent?.id;
    return intent ? { kind: "refund", intent, refunded: o.amount_refunded } : { kind: "ignore" };
  }
  return { kind: "ignore" };
}

/** The email a homeowner gets. @param {any} o */
export function emailFor({ kind, doc, biz, link, due }) {
  const invoice = kind === "invoice";
  const first = esc(String(doc.to_name || "").trim().split(/\s+/)[0] || "there");
  const name = esc(biz.business_name);
  const rows = doc.lines.map((l) => `<tr><td style="padding:10px 0;border-bottom:1px solid #E3E7EE">${esc(l.d)}</td><td align="right" style="padding:10px 0;border-bottom:1px solid #E3E7EE;white-space:nowrap">${money(l.p)}</td></tr>`).join("");
  const amount = invoice ? due : doc.total;
  const subject = `${invoice ? "Invoice" : "Your quote"} ${doc.number} from ${biz.business_name}`.replace(/[\r\n]+/g, " ");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#F3F5F9;font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#0A1730">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:20px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;background:#fff;border-radius:16px">
<tr><td style="padding:26px 24px 0;font-size:20px;font-weight:700">${name}</td></tr>
<tr><td style="padding:16px 24px 26px;font-size:16px;line-height:1.55">
<p style="margin:0 0 14px">Hi ${first},</p>
<p style="margin:0 0 14px">${invoice ? "Thanks for having us. Here's your invoice." : "Thanks for getting in touch. Here's your quote."}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:16px">${rows}
<tr><td style="padding:12px 0;font-weight:700">${invoice ? "To pay" : "Total"}</td><td align="right" style="padding:12px 0;font-weight:700">${money(amount)}</td></tr></table>
${doc.note && !invoice ? `<p style="margin:6px 0 14px;white-space:pre-line">${esc(doc.note)}</p>` : ""}
<p style="margin:12px 0 18px"><a href="${esc(link)}" style="display:block;background:#1A64E8;color:#fff;text-decoration:none;font-weight:600;padding:14px;border-radius:12px;text-align:center">${invoice ? "View and pay invoice" : "View and accept quote"}</a></p>
<p style="margin:0;font-size:14px;color:#44506A">Questions? Reply to this email${biz.ai_number ? ` or call ${esc(biz.ai_number)}` : ""}.</p>
</td></tr></table></td></tr></table></body></html>`;
  return { subject, html };
}
