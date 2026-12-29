// team: a business owner's workers and their logins.
// Deploy with JWT verification OFF: someone opening an invite has no login yet. Each action checks its own caller.
//
//   Owner (signed in):  add, resend, remove
//   Invite link:        invite, join
//
// An invite is a long random token, emailed to the worker, good for 7 days and one use. Only its hash is
// stored. Opening it proves they own that email address, so they choose their own password.
import { createClient } from "npm:@supabase/supabase-js@2";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "";
const SITE = (Deno.env.get("SITE_URL") ?? "https://app.foner.uk").replace(/\/$/, "");
const db = createClient(SB_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const MAX_WORKERS = 20, MAX_INVITES = 10, INVITE_DAYS = 7;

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
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const hash = async (s: string) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

// Looked up with the caller's own session, so row-level security decides which businesses they can use.
async function owner(req: Request, id: unknown) {
  const auth = req.headers.get("Authorization") ?? "";
  const user = createClient(SB_URL, SB_ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data, error } = await user.auth.getUser(auth.replace(/^Bearer /, ""));
  if (error || !data?.user) throw new Stop(401, "Sign in required");
  if (!UUID.test(String(id))) throw new Stop(400, "Which business?");
  const biz = must(await user.from("clients").select("id, business_name, notification_email, team_enabled").eq("id", id).maybeSingle());
  if (!biz) throw new Stop(404, "Business not found");
  if (!biz.team_enabled) throw new Stop(403, "Worker logins aren't switched on for this business yet");
  return biz as Row;
}

async function sendInvite(worker: Row, biz: Row) {
  if (worker.invites >= MAX_INVITES) throw new Stop(429, "That's too many invites. Remove them and add them again.");
  const token = hex(crypto.getRandomValues(new Uint8Array(24)));
  // The new link goes in first, which also stops any older one working
  must(await db.from("workers").update({ invite_hash: await hash(token), invite_expires_at: new Date(Date.now() + INVITE_DAYS * 86400000).toISOString(), invites: worker.invites + 1 }).eq("id", worker.id).select("id"));
  const cfg = must(await db.rpc("mail_config"));
  if (!cfg?.mail_webhook) throw new Error("mail config missing");
  const res = await fetch(cfg.mail_webhook, {
    method: "POST",
    headers: { "content-type": "application/json", "x-foner-key": cfg.mail_key },
    body: JSON.stringify({
      to: worker.email, subject: `Your ${biz.business_name} diary`.replace(/[\r\n]+/g, " "), sender_name: biz.business_name, reply_to: biz.notification_email ?? undefined,
      html: `<!doctype html><html lang="en"><body style="margin:0;padding:24px 16px;font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;font-size:16px;line-height:1.55;color:#0A1730"><div style="max-width:500px;margin:0 auto">
<p>Hi ${esc(worker.name.split(/\s+/)[0])},</p>
<p>${esc(biz.business_name)} uses foner to plan work. You can see your jobs on your phone, get directions and mark them as done.</p>
<p style="margin:22px 0"><a href="${SITE}/#/join/${token}" style="display:block;background:#1A64E8;color:#fff;text-decoration:none;font-weight:600;padding:14px;border-radius:12px;text-align:center">Choose a password</a></p>
<p style="font-size:14px;color:#44506A">This link is just for you and works for ${INVITE_DAYS} days. Not expecting it? You can ignore this email.</p></div></body></html>`,
    }),
  });
  const text = await res.text();
  if (!res.ok || /"ok"\s*:\s*false/.test(text)) throw new Error(`mail ${res.status}`);
}

async function add(biz: Row, b: Row) {
  const name = String(b.name ?? "").trim().replace(/\s+/g, " "), email = String(b.email ?? "").trim().toLowerCase();
  if (!name || name.length > 60) throw new Stop(400, "Add their name.");
  if (!/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(email) || email.length > 200) throw new Stop(400, "Check their email address.");
  if (must(await db.rpc("team_email_check", { p_email: email })).owner) throw new Stop(409, "That email already has a foner login. Use a different one for this worker.");
  const { count, error: cErr } = await db.from("workers").select("id", { count: "exact", head: true }).eq("client_id", biz.id).eq("active", true);
  if (cErr) throw cErr;
  if ((count ?? 0) >= MAX_WORKERS) throw new Stop(409, `You can have up to ${MAX_WORKERS} workers.`);
  const { data: worker, error } = await db.from("workers").insert({ client_id: biz.id, name, email }).select().single();
  if (error?.code === "23505") throw new Stop(409, "That email is already set up as a worker.");
  if (error) throw error;
  try { await sendInvite(worker, biz); } catch (e) {
    console.error("add", e);
    await db.from("workers").delete().eq("id", worker.id);
    throw new Stop(502, "The invite didn't send, so they haven't been added. Try again in a minute.");
  }
  return { ok: true };
}
async function mine(biz: Row, id: unknown) {
  if (!UUID.test(String(id))) throw new Stop(400, "Which worker?");
  const w = must(await db.from("workers").select("*").eq("id", id).eq("client_id", biz.id).eq("active", true).maybeSingle());
  if (!w) throw new Stop(404, "Worker not found");
  return w as Row;
}

// ---------- the worker, from their invite ----------
async function byToken(token: unknown) {
  if (!/^[0-9a-f]{48}$/.test(String(token))) throw new Stop(404, "This link isn't right. Check you opened the whole link.");
  const w = must(await db.from("workers").select("*, clients(business_name, team_enabled, active)").eq("invite_hash", await hash(String(token))).eq("active", true).maybeSingle());
  if (!w || !w.clients.team_enabled || !w.clients.active || new Date(w.invite_expires_at) < new Date()) throw new Stop(410, "This link has been used or has run out. If you've already chosen a password, sign in. If not, ask for a new invite.");
  return w as Row;
}
async function join(b: Row) {
  const w = await byToken(b.token), password = String(b.password ?? "");
  if (password.length < 8 || password.length > 72) throw new Stop(400, "Use a password of at least 8 characters.");
  const known = must(await db.rpc("team_email_check", { p_email: w.email }));
  if (known.owner) throw new Stop(409, "This email already has a foner login. Ask for an invite to a different one.");
  // Use the link up first, so two taps can't both go through
  const claimed = must(await db.from("workers").update({ invite_hash: null }).eq("id", w.id).eq("invite_hash", w.invite_hash).eq("active", true).select("id"));
  if (!claimed.length) throw new Stop(409, "This link has just been used. Try signing in.");
  const { error } = known.user_id
    ? await db.auth.admin.updateUserById(known.user_id, { password, email_confirm: true })
    : await db.auth.admin.createUser({ email: w.email, password, email_confirm: true });
  if (error) {
    await db.from("workers").update({ invite_hash: w.invite_hash }).eq("id", w.id).is("invite_hash", null); // let them try again
    if (error.code === "weak_password") throw new Stop(400, "That password is too easy to guess. Try a longer one.");
    throw error;
  }
  must(await db.from("workers").update({ joined_at: w.joined_at ?? new Date().toISOString() }).eq("id", w.id).select("id"));
  return { ok: true, email: w.email };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const b: Row = await req.json().catch(() => ({}));
    if (b?.action === "invite") { const w = await byToken(b.token); return json({ business: w.clients.business_name, email: w.email }); }
    if (b?.action === "join") return json(await join(b));
    const biz = await owner(req, b?.client_id);
    if (b.action === "add") return json(await add(biz, b));
    if (b.action === "resend") {
      const w = await mine(biz, b.worker_id);
      try { await sendInvite(w, biz); } catch (e) { if (e instanceof Stop) throw e; console.error("resend", e); throw new Stop(502, "The invite didn't send. Try again in a minute."); }
      return json({ ok: true });
    }
    if (b.action === "remove") {
      const w = await mine(biz, b.worker_id);
      must(await db.from("workers").update({ active: false, invite_hash: null }).eq("id", w.id).select("id"));
      return json({ ok: true });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    if (e instanceof Stop) return json({ error: e.message }, e.status);
    console.error("team", e);
    return json({ error: "Something went wrong. Try again in a minute." }, 500);
  }
});
