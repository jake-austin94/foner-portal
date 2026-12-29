// quotes-webhook: Stripe reports payments and refunds on the cleaners' own accounts.
// A separate endpoint from stripe-webhook, because Stripe sends "Connected accounts" events separately
// and signs them with a different secret. Deploy with JWT verification OFF; the signature is the check.
//
// Secrets: STRIPE_SECRET_KEY, STRIPE_CONNECT_WEBHOOK_SECRET (whsec_...).
import Stripe from "npm:stripe@23.0.0";
import { createClient } from "npm:@supabase/supabase-js@2";
import { planPayment } from "../quotes/logic.js";

const KEY = Deno.env.get("STRIPE_SECRET_KEY") ?? "";
const SECRET = Deno.env.get("STRIPE_CONNECT_WEBHOOK_SECRET") ?? "";
const stripe = new Stripe(KEY, { apiVersion: "2026-10-28.endive" as never });
const provider = Stripe.createSubtleCryptoProvider();
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return reply(405, { error: "POST only" });
  if (!SECRET) return reply(503, { error: "Not switched on yet" });
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(await req.text(), req.headers.get("stripe-signature") ?? "", SECRET, undefined, provider);
  } catch { return reply(400, { error: "Bad signature" }); }
  // Live Connect endpoints also receive test events. A test payment must never settle a real invoice.
  if (event.livemode !== /^[sr]k_live_/.test(KEY)) return reply(200, { ignored: "other mode" });

  try {
    const plan = planPayment(event);
    if (plan.kind === "ignore") return reply(200, { ignored: true });
    // The account that took the money must be the one belonging to the business on the invoice.
    const { data: biz, error } = await db.from("payment_settings").select("client_id").eq("stripe_account_id", event.account!).maybeSingle();
    if (error) throw error;
    if (!biz) return reply(200, { ignored: "unknown account" });

    if (plan.kind === "paid") {
      const { data: doc, error: dErr } = await db.from("job_docs").select("id").eq("id", plan.docId).eq("client_id", biz.client_id).maybeSingle();
      if (dErr) throw dErr;
      if (!doc) return reply(200, { ignored: "unknown invoice" });
      const { error: pErr } = await db.rpc("job_doc_pay", { p_doc: doc.id, p_amount: plan.amount, p_method: "card", p_session: plan.session, p_intent: plan.intent });
      if (pErr) throw pErr;
    } else {
      const { data: row, error: rErr } = await db.from("job_payments").update({ refunded: plan.refunded }).eq("stripe_intent", plan.intent).eq("client_id", biz.client_id).select("doc_id").maybeSingle();
      if (rErr) throw rErr;
      if (row) { const { error: sErr } = await db.rpc("job_doc_settle", { p_doc: row.doc_id }); if (sErr) throw sErr; }
    }
    return reply(200, { ok: true });
  } catch (e) {
    console.error("quotes-webhook", event.type, e);
    return reply(500, { error: "Handler failed" }); // Stripe tries again later
  }
});
