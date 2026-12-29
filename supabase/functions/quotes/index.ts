// quotes: quotes, invoices and payment between a cleaner and their customer.
// Deploy with JWT verification OFF: homeowners have no login. Each action checks its own caller.
//
//   Cleaner (signed in):  send, mark_paid, save_bank, connect, connect_status
//   Homeowner (link):     view, accept, decline, pay
//
// The homeowner's link carries a long random token; it is the only thing that opens a quote.
// Card payments are direct charges on the cleaner's OWN Stripe account: foner never holds the money
// and takes no fee. Stripe takes its fee from the cleaner.
//
// Secrets: STRIPE_SECRET_KEY (needs Connect permissions, see QUOTES.md). Optional: SITE_URL,
// and for paid texts TWILIO_ACCOUNT_SID, TWILIO_API_KEY, TWILIO_API_SECRET, TWILIO_FROM.
import Stripe from "npm:stripe@23.0.0";
import { createClient } from "npm:@supabase/supabase-js@2";
import { cleanLines, DEPOSITS, depositFor, dueNow, emailFor, isEmail, money, paidSum, ukMobile } from "./logic.js";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "";
const SITE = (Deno.env.get("SITE_URL") ?? "https://app.foner.uk").replace(/\/$/, "");
const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY") ?? "", { apiVersion: "2026-10-28.endive" as never, httpClient: Stripe.createFetchHttpClient() });
const db = createClient(SB_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

// Cards stay off until the webhook that records them is set up, so money can never arrive unnoticed.
const CARDS = !!Deno.env.get("STRIPE_CONNECT_WEBHOOK_SECRET");

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
class Stop extends Error { constructor(public status: number, message: string) { super(message); } }
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
// deno-lint-ignore no-explicit-any
const must = ({ data, error }: { data: any; error: any }) => { if (error) throw error; return data; };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const today = (plus = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date(Date.now() + plus * 86400000));
const now = () => new Date().toISOString();
const link = (d: Row) => `${SITE}/quote.html#${d.token}`;
const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("");
const payments = async (docId: string) => must(await db.from("job_payments").select("amount, refunded").eq("doc_id", docId)) as Row[];
const BIZ = "id, business_name, ai_number, notification_email, invoicing_enabled, texts_enabled";

// ---------- who is asking ----------
async function ownerClient(req: Request) {
  const auth = req.headers.get("Authorization") ?? "";
  const user = createClient(SB_URL, SB_ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data, error } = await user.auth.getUser(auth.replace(/^Bearer /, ""));
  if (error || !data?.user) throw new Stop(401, "Sign in required");
  return user;
}
// Looked up with the caller's own session, so row-level security decides which businesses they can use.
async function business(user: Awaited<ReturnType<typeof ownerClient>>, id: unknown) {
  if (!UUID.test(String(id))) throw new Stop(400, "Which business?");
  const biz = must(await user.from("clients").select(BIZ).eq("id", id).maybeSingle());
  if (!biz) throw new Stop(404, "Business not found");
  if (!biz.invoicing_enabled) throw new Stop(403, "Quotes and invoices aren't switched on for this business yet");
  return biz as Row;
}
async function byToken(token: unknown) {
  if (!/^[0-9a-f]{48}$/.test(String(token))) throw new Stop(404, "This link isn't right. Check you have the whole link.");
  const doc = must(await db.from("job_docs").select("*").eq("token", token).maybeSingle());
  if (!doc) throw new Stop(404, "This link no longer works. Ask for a new one.");
  return doc as Row;
}

// ---------- telling people ----------
async function sendMail(to: string, mail: { subject: string; html: string }, biz: Row) {
  const cfg = must(await db.rpc("mail_config"));
  if (!cfg?.mail_webhook) throw new Error("mail config missing");
  const res = await fetch(cfg.mail_webhook, {
    method: "POST",
    headers: { "content-type": "application/json", "x-foner-key": cfg.mail_key },
    body: JSON.stringify({ to, subject: mail.subject, html: mail.html, reply_to: biz.notification_email ?? undefined, sender_name: biz.business_name }),
  });
  const text = await res.text();
  if (!res.ok || /"ok"\s*:\s*false/.test(text)) throw new Error(`mail ${res.status}`);
}
// A text is an extra. If it fails, the email has still gone, so we say so instead of failing.
async function sendText(phone: string, body: string) {
  const [sid, key, secret, from] = ["TWILIO_ACCOUNT_SID", "TWILIO_API_KEY", "TWILIO_API_SECRET", "TWILIO_FROM"].map((k) => Deno.env.get(k));
  if (!sid || !key || !secret || !from) return false;
  try {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: "POST",
      headers: { Authorization: "Basic " + btoa(`${key}:${secret}`), "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ To: phone, From: from, Body: body }),
    });
    if (!res.ok) console.error("text", res.status);
    await res.body?.cancel();
    return res.ok;
  } catch (e) { console.error("text", e); return false; }
}
// Let the cleaner know. Never blocks what the homeowner is doing.
async function tellCleaner(doc: Row, subject: string, line: string) {
  try {
    const biz = must(await db.from("clients").select(BIZ).eq("id", doc.client_id).single());
    if (!biz.notification_email) return;
    const safe = line.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));
    await sendMail(biz.notification_email, { subject, html: `<p>${safe}</p><p><a href="${SITE}/#/jobs/${doc.job_id}">Open the job in foner</a></p>` }, { business_name: "foner" });
  } catch (e) { console.error("tellCleaner", e); }
}

// ---------- cleaner ----------
async function send(user: Awaited<ReturnType<typeof ownerClient>>, b: Row) {
  const biz = await business(user, b.client_id);
  const invoice = b.kind === "invoice";
  if (!invoice && b.kind !== "quote") throw new Stop(400, "Quote or invoice?");
  if (!UUID.test(String(b.job_id))) throw new Stop(400, "Which job?");
  const job = must(await db.from("jobs").select("*").eq("id", b.job_id).eq("client_id", biz.id).maybeSingle()) as Row | null;
  if (!job) throw new Stop(404, "Job not found");
  const cust = must(await db.from("customers").select("name, phone, email").eq("id", job.customer_id).single()) as Row;

  const checked = cleanLines(b.lines);
  if ("error" in checked) throw new Stop(400, checked.error!);
  const { lines, total } = checked as { lines: Row[]; total: number };
  const email = String(b.email ?? "").trim();
  if (!isEmail(email)) throw new Stop(400, "Check the customer's email address.");
  const pct = Number(b.deposit ?? 0);
  if (!DEPOSITS.includes(pct)) throw new Stop(400, "Pick a deposit from the list.");

  const old = must(await db.from("job_docs").select("*").eq("job_id", job.id).maybeSingle()) as Row | null;
  if (old && !invoice && !["sent", "declined"].includes(old.status)) throw new Stop(409, "They've already accepted this quote, so it can't be changed.");
  if (old?.status === "paid") throw new Stop(409, "This invoice is already paid.");
  if (old && old.sends >= 20) throw new Stop(429, "This has been sent too many times. Call the customer instead.");
  const paid = old ? paidSum(await payments(old.id)) : 0;
  if (total <= paid) throw new Stop(400, `They've already paid ${money(paid)}, so the total must be more than that.`);

  const row: Row = {
    lines, total, note: String(b.note ?? "").trim().slice(0, 1000), to_name: cust.name, to_email: email, to_phone: cust.phone, sends: (old?.sends ?? 0) + 1,
    ...(invoice
      ? { status: "invoiced", deposit: Math.min(old?.deposit ?? 0, total), invoice_sent_at: now(), due_on: today(7) }
      : { status: "sent", deposit: depositFor(total, pct), quote_sent_at: now(), expires_on: today(30), declined_at: null }),
  };
  let doc: Row;
  if (old) {
    // Only if nothing changed while the cleaner was typing (they may have accepted it a second ago).
    const saved = must(await db.from("job_docs").update(row).eq("id", old.id).eq("updated_at", old.updated_at).select().maybeSingle());
    if (!saved) throw new Stop(409, "This quote just changed. Reload and try again.");
    doc = saved;
  } else {
    doc = must(await db.from("job_docs").insert({ ...row, client_id: biz.id, job_id: job.id, token: newToken(), number: 0 }).select().single());
  }

  const pounds = total / 100;
  try {
    await sendMail(email, emailFor({ kind: b.kind, doc, biz, link: link(doc), due: dueNow(doc, paid) }), biz);
  } catch (e) {
    console.error("send", e);
    // Put it back as it was, so the app never says "sent" when it wasn't.
    if (old) { const { id: _i, updated_at: _u, ...was } = old; await db.from("job_docs").update(was).eq("id", old.id); }
    else await db.from("job_docs").delete().eq("id", doc.id);
    throw new Stop(502, "The email didn't send. Nothing has changed, so try again in a minute.");
  }
  if (!cust.email) must(await db.from("customers").update({ email }).eq("id", job.customer_id).select("id"));
  if (invoice) {
    must(await db.from("jobs").update({ stage: "completed", won_amount: pounds, won_at: job.won_at ?? today(), completed_at: job.completed_at ?? today() }).eq("id", job.id).select("id"));
  } else {
    const stage = ["won", "booked", "completed"].includes(job.stage) ? job.stage : "quoted";
    must(await db.from("jobs").update({ stage, quote_amount: pounds, quoted_at: today(), lost_reason: null, lost_at: null }).eq("id", job.id).select("id"));
    const open = must(await db.from("events").select("id").eq("job_id", job.id).eq("kind", "callback").eq("done", false).limit(1)) as Row[];
    if (!open.length) must(await db.from("events").insert({ client_id: biz.id, job_id: job.id, customer_id: job.customer_id, kind: "callback", all_day: true, starts_at: `${today(3)}T12:00:00.000Z`, ends_at: `${today(4)}T12:00:00.000Z`, title: `Chase quote (${money(total)})` }).select("id"));
  }

  let text = "none";
  if (b.text) {
    const mobile = biz.texts_enabled ? ukMobile(cust.phone) : null;
    text = mobile && await sendText(mobile, `${biz.business_name}: here's your ${invoice ? "invoice" : "quote"} ${link(doc)}`) ? "sent" : "failed";
  }
  return { ok: true, text };
}

async function markPaid(user: Awaited<ReturnType<typeof ownerClient>>, b: Row) {
  const biz = await business(user, b.client_id);
  if (!UUID.test(String(b.doc_id)) || !Number.isInteger(b.amount)) throw new Stop(400, "Which payment?");
  const doc = must(await db.from("job_docs").select("id").eq("id", b.doc_id).eq("client_id", biz.id).maybeSingle());
  if (!doc) throw new Stop(404, "Invoice not found");
  const { error } = await db.rpc("job_doc_pay", { p_doc: doc.id, p_amount: b.amount, p_method: "bank" });
  if (error) throw new Stop(409, "That's already been marked as paid. Reload to see the latest.");
  return { ok: true };
}

async function saveBank(user: Awaited<ReturnType<typeof ownerClient>>, b: Row) {
  const biz = await business(user, b.client_id);
  const name = String(b.bank_name ?? "").trim(), sort = String(b.sort_code ?? "").replace(/[\s-]/g, ""), acc = String(b.account_number ?? "").replace(/\s/g, "");
  const clear = !name && !sort && !acc;
  if (!clear && (!name || name.length > 80 || !/^\d{6}$/.test(sort) || !/^\d{8}$/.test(acc))) throw new Stop(400, "Check the details: a name, a 6-digit sort code and an 8-digit account number.");
  must(await db.from("payment_settings").upsert({ client_id: biz.id, bank_name: clear ? null : name, sort_code: clear ? null : sort, account_number: clear ? null : acc }, { onConflict: "client_id" }).select("client_id"));
  return { ok: true };
}

// The cleaner's own Stripe account: Stripe collects its fees from them and carries the risk, not foner.
async function connect(user: Awaited<ReturnType<typeof ownerClient>>, b: Row) {
  const biz = await business(user, b.client_id);
  if (!CARDS) throw new Stop(503, "Card payments aren't switched on yet");
  let id = must(await db.from("payment_settings").select("stripe_account_id").eq("client_id", biz.id).maybeSingle())?.stripe_account_id;
  if (!id) {
    const account = await stripe.v2.core.accounts.create({
      display_name: biz.business_name,
      ...(biz.notification_email ? { contact_email: biz.notification_email } : {}),
      dashboard: "full",
      identity: { country: "gb" },
      configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
      defaults: { currency: "gbp", responsibilities: { fees_collector: "stripe", losses_collector: "stripe" } },
    }, { idempotencyKey: `foner-connect-${biz.id}` });
    id = account.id;
    must(await db.from("payment_settings").upsert({ client_id: biz.id, stripe_account_id: id }, { onConflict: "client_id" }).select("client_id"));
  }
  const l = await stripe.v2.core.accountLinks.create({
    account: id,
    use_case: { type: "account_onboarding", account_onboarding: { refresh_url: `${SITE}/#/payments`, return_url: `${SITE}/#/payments` } },
  });
  return { url: l.url };
}
async function connectStatus(user: Awaited<ReturnType<typeof ownerClient>>, b: Row) {
  const biz = await business(user, b.client_id);
  if (!CARDS) return { off: true };
  const s = must(await db.from("payment_settings").select("*").eq("client_id", biz.id).maybeSingle()) as Row | null;
  if (!s?.stripe_account_id) return { started: false, ready: false };
  const a = await stripe.v2.core.accounts.retrieve(s.stripe_account_id, { include: ["configuration.merchant"] });
  const ready = a.configuration?.merchant?.capabilities?.card_payments?.status === "active";
  if (ready !== s.cards_ready) must(await db.from("payment_settings").update({ cards_ready: ready }).eq("client_id", biz.id).select("client_id"));
  return { started: true, ready };
}

// ---------- homeowner ----------
async function view(doc: Row) {
  const [biz, pay, got] = await Promise.all([
    db.from("clients").select(BIZ).eq("id", doc.client_id).single().then(must),
    db.from("payment_settings").select("*").eq("client_id", doc.client_id).maybeSingle().then(must),
    payments(doc.id),
  ]);
  const paid = paidSum(got);
  // Only what the page shows. Never the internal ids, the Stripe account or the cleaner's own email.
  return {
    business: biz.business_name, phone: biz.ai_number, number: doc.number, name: doc.to_name, status: doc.status,
    lines: doc.lines, note: doc.note, total: doc.total, deposit: doc.deposit, paid, due: dueNow(doc, paid),
    expires_on: doc.expires_on, expired: doc.status === "sent" && doc.expires_on < today(), due_on: doc.due_on,
    card: CARDS && !!pay?.cards_ready, bank: pay?.account_number ? { name: pay.bank_name, sort: pay.sort_code, account: pay.account_number } : null,
  };
}
async function answer(doc: Row, yes: boolean) {
  if (doc.status !== "sent") return view(doc); // a second tap, or an old tab: just show where things are
  if (yes && doc.expires_on < today()) throw new Stop(409, "This quote has expired. Ask for a new one.");
  const { data: saved, error } = await db.from("job_docs")
    .update(yes ? { status: "accepted", accepted_at: now() } : { status: "declined", declined_at: now() })
    .eq("id", doc.id).eq("status", "sent").eq("updated_at", doc.updated_at).select().maybeSingle();
  if (error) throw error;
  if (!saved) throw new Stop(409, "This quote has just been updated. Reload to see the latest.");
  const job = must(await db.from("jobs").select("stage").eq("id", doc.job_id).single());
  if (yes) {
    const stage = ["booked", "completed"].includes(job.stage) ? job.stage : "won";
    must(await db.from("jobs").update({ stage, won_amount: doc.total / 100, won_at: today() }).eq("id", doc.job_id).select("id"));
    must(await db.from("events").update({ done: true }).eq("job_id", doc.job_id).eq("kind", "callback").eq("done", false).select("id"));
  }
  const who = doc.to_name || "Your customer";
  await tellCleaner(saved, yes ? `Quote ${doc.number} accepted: ${money(doc.total)}` : `Quote ${doc.number} declined`, yes ? `${who} accepted your quote for ${money(doc.total)}.` : `${who} said no to your quote for ${money(doc.total)}. The job is still open in case you want to call them.`);
  return view(saved);
}
async function pay(doc: Row) {
  const [s, got] = await Promise.all([db.from("payment_settings").select("stripe_account_id, cards_ready").eq("client_id", doc.client_id).maybeSingle().then(must), payments(doc.id)]);
  const paid = paidSum(got), due = dueNow(doc, paid);
  if (due <= 0) throw new Stop(409, "There's nothing to pay right now.");
  if (!CARDS || !s?.cards_ready) throw new Stop(409, "Card payment isn't available. Please pay by bank transfer.");
  const make = (extra: string) => stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [{ quantity: 1, price_data: { currency: "gbp", unit_amount: due, product_data: { name: doc.status === "accepted" ? `Deposit for quote ${doc.number}` : `Invoice ${doc.number}` } } }],
    customer_email: doc.to_email,
    metadata: { foner_doc: doc.id },
    success_url: `${SITE}/quote.html?paid=1#${doc.token}`,
    cancel_url: link(doc),
  }, {
    stripeAccount: s.stripe_account_id,
    // Same amount owed = same payment page, so two open tabs can't take the money twice.
    idempotencyKey: `foner-pay-${doc.id}-${doc.status}-${due}-${paid}-${doc.sends}${extra}`,
  });
  let session = await make("");
  if ((session.expires_at ?? 0) * 1000 < Date.now() + 60000) session = await make(`-${today()}`);
  return { url: session.url };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const b: Row = await req.json().catch(() => ({}));
    switch (b?.action) {
      case "view": return json(await view(await byToken(b.token)));
      case "accept": return json(await answer(await byToken(b.token), true));
      case "decline": return json(await answer(await byToken(b.token), false));
      case "pay": return json(await pay(await byToken(b.token)));
    }
    const user = await ownerClient(req);
    switch (b?.action) {
      case "send": return json(await send(user, b));
      case "mark_paid": return json(await markPaid(user, b));
      case "save_bank": return json(await saveBank(user, b));
      case "connect": return json(await connect(user, b));
      case "connect_status": return json(await connectStatus(user, b));
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    if (e instanceof Stop) return json({ error: e.message }, e.status);
    console.error("quotes", e);
    return json({ error: "Something went wrong. Try again in a minute." }, 500);
  }
});
