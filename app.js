// foner customer portal — plain JS, no build step.
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_KEY, SUPPORT_EMAIL } from "./config.js";

const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});

const TZ = "Europe/London";
const LIST_COLS =
  "id,client_id,started_at,duration_secs,kind,title,summary,caller_name,caller_number,caller_id_number,address,caller_email,service,quote_method,visit_preference,notes,ended_reason,status,handled_at,handled_by,source,customer_id,job_id,read_at,hidden_reason";

const state = {
  session: null,
  email: "",
  isAdmin: false,
  clients: [],
  clientId: null,
  calls: [],
  callsFor: null,
  requests: [],
  requestsFor: null,
  customers: [],
  jobs: [],
  events: [],
  docs: [], // quotes and invoices, only for businesses with invoicing_enabled
  docPays: [],
  workers: [], // only for businesses with team_enabled
  calWho: "all", // calendar: "all", "me" or a worker's id
  worker: null, // set when the person signed in is a worker, not an owner: { name, business }
  crmFor: null,
  channel: null,
  filter: "todo",
  query: "",
  jobFilter: "active",
  jobQuery: "",
  custQuery: "",
  calStart: null, // London day key for the first day shown in the calendar
  moneyPeriod: "month",
  homePeriod: "all", // Home summary: "all" or "month". Not saved, so every reload starts on all time.
  recovery: false,
  noSignal: false, // couldn't reach foner while opening, so we don't yet know who's signed in or their business
  started: false, // the first sign-in check has finished
};

const app = document.getElementById("app");
const desktop = window.matchMedia("(min-width: 960px)");

// ---------- small helpers ----------
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};
const client = () => state.clients.find((c) => c.id === state.clientId) || null;
// Customers with a website from foner but no receptionist: clients.details.website_only is true.
// They get their website forms and visitor numbers, and none of the call, job or receptionist screens.
const webOnly = () => client()?.details?.website_only === true;
const firstName = (s) => String(s || "").trim().split(/\s+/)[0] || "";

function toast(msg, ms = 3200) {
  const t = document.getElementById("toast");
  t.innerHTML = msg;
  t.classList.add("show");
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove("show"), ms);
}

const KIND = {
  enquiry: "New enquiry",
  message: "Message",
  no_details: "No details given",
  silent: "Silent call",
  other: "Other call",
};
const STATUS = { pending: "Sent", in_progress: "Being worked on", done: "Done", declined: "Not changed" };

function numberOf(c) {
  // A stated number is only trusted if it's a whole UK number; otherwise use caller ID
  const stated = String(c.caller_number || "").replace(/\D/g, "");
  return stated.length >= 10 ? c.caller_number : c.caller_id_number || c.caller_number || "";
}
function digits(s) { return String(s || "").replace(/[^0-9+]/g, ""); }
function prettyNumber(n) {
  const d = String(n || "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("07")) return `${d.slice(0, 5)} ${d.slice(5)}`;
  if (d.length === 11 && d.startsWith("01")) return `${d.slice(0, 5)} ${d.slice(5)}`;
  if (d.length === 11 && d.startsWith("02")) return `${d.slice(0, 3)} ${d.slice(3, 7)} ${d.slice(7)}`;
  return n || "";
}
function waLink(n) {
  const d = String(n || "").replace(/\D/g, "");
  return d.length === 11 && d.startsWith("07") ? `https://wa.me/44${d.slice(1)}` : "";
}
function displayName(c) {
  return c.caller_name || (numberOf(c) ? prettyNumber(numberOf(c)) : "Unknown caller");
}
// Website forms arrive as calls with source "website" (see private.web_enquiry_to_call).
const isWeb = (c) => c?.source === "website";
const kindLabel = (c) => (isWeb(c) ? "Website form" : KIND[c.kind] || "Call");
function whatLine(c) {
  return c.service ? cap(c.service) : c.title || KIND[c.kind] || "Call";
}
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "");
function shortAddress(a) {
  if (!a) return "";
  return a.length > 48 ? a.slice(0, 46) + "…" : a;
}

const dayKey = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const timeFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short", day: "numeric", month: "short" });
const longFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

function ago(iso) {
  const d = new Date(iso);
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins} min ago`;
  const today = dayKey(new Date());
  const yest = dayKey(new Date(Date.now() - 86400000));
  if (dayKey(d) === today) return timeFmt.format(d);
  if (dayKey(d) === yest) return `Yesterday ${timeFmt.format(d)}`;
  return dayFmt.format(d);
}
function dayLabel(iso) {
  const d = new Date(iso);
  if (dayKey(d) === dayKey(new Date())) return "Today";
  if (dayKey(d) === dayKey(new Date(Date.now() - 86400000))) return "Yesterday";
  return new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" }).format(d);
}
function dur(s) {
  s = Number(s) || 0;
  if (s < 60) return `${s} sec`;
  const m = Math.floor(s / 60), r = s % 60;
  return r ? `${m} min ${r} sec` : `${m} min`;
}
function greeting() {
  const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }).format(new Date()));
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}
function monthStart() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit" }).format(new Date());
  return new Date(`${parts}-01T00:00:00`);
}
const gbp = (n) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 0 }).format(Number(n) || 0);

// ---------- CRM vocabulary ----------
const STAGES = {
  new: "New enquiry",
  visit_booked: "Quote visit booked",
  quoted: "Quoted",
  won: "Won",
  booked: "Job booked",
  completed: "Completed",
  lost: "Lost",
};
const STAGE_ORDER = ["new", "visit_booked", "quoted", "won", "booked", "completed"];
const OPEN_STAGES = ["new", "visit_booked", "quoted", "won", "booked"];
const EVENT_KIND = { quote_visit: "Quote visit", job: "Job", callback: "Call back" };
const SOURCES = {
  foner_call: "foner call",
  phone: "Phone (direct)",
  whatsapp: "WhatsApp",
  facebook: "Facebook",
  website: "Website",
  referral: "Referral",
  repeat: "Repeat customer",
  other: "Other",
};
const LOST_REASONS = ["Too expensive", "Went with someone else", "No reply", "Not something we do", "Other"];

// ---------- dates (all shown in UK time) ----------
const todayKey = () => dayKey(new Date());
function addDays(key, n) {
  const d = new Date(`${key}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function londonISO(dateKey, time) {
  // Turn a UK wall-clock date + time into a UTC timestamp, allowing for BST
  const guess = new Date(`${dateKey}T${time}:00Z`);
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(guess).map((x) => [x.type, x.value]));
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return new Date(guess.getTime() - (wall - guess.getTime())).toISOString();
}
const noonISO = (key) => `${key}T12:00:00.000Z`; // all-day events are stored at midday UTC
function eventDays(e) {
  if (!e.all_day) return [dayKey(new Date(e.starts_at))];
  const first = e.starts_at.slice(0, 10);
  const end = e.ends_at ? e.ends_at.slice(0, 10) : addDays(first, 1);
  const out = [];
  for (let k = first; k < end && out.length < 31; k = addDays(k, 1)) out.push(k);
  return out.length ? out : [first];
}
function prettyDay(key, withYear = false) {
  if (key === todayKey()) return "Today";
  if (key === addDays(todayKey(), 1)) return "Tomorrow";
  if (key === addDays(todayKey(), -1)) return "Yesterday";
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}) })
    .format(new Date(`${key}T12:00:00Z`));
}
function eventTime(e) {
  if (e.all_day) {
    const days = eventDays(e).length;
    return days > 1 ? `${days} days` : "All day";
  }
  return timeFmt.format(new Date(e.starts_at));
}
function mondayOf(key) {
  const d = new Date(`${key}T12:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  return addDays(key, -dow);
}
const inputDate = (key) => key; // <input type=date> already uses YYYY-MM-DD

// ---------- CRM lookups ----------
const customerById = (id) => state.customers.find((c) => c.id === id) || null;
const jobById = (id) => state.jobs.find((j) => j.id === id) || null;
const jobValue = (j) => Number(j.won_amount ?? j.quote_amount ?? 0);
function custName(cu) { return cu?.name || (cu?.phone ? prettyNumber(cu.phone) : "Unnamed customer"); }
function nextEventFor(jobId) {
  const now = Date.now() - 3600000;
  return state.events
    .filter((e) => e.job_id === jobId && !e.done && new Date(e.ends_at || e.starts_at).getTime() >= now)
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at))[0] || null;
}
const live = (c) => !c.hidden_reason; // spam/test calls are hidden from lists and stats
const unread = () => state.calls.filter((c) => live(c) && !c.read_at && c.kind !== "silent");

// ---------- icons ----------
const I = {
  globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/></svg>',
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>',
  calls: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r="1"/><circle cx="3.5" cy="12" r="1"/><circle cx="3.5" cy="18" r="1"/></svg>',
  agent: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="2.5" y="13" width="4" height="6" rx="1.5"/><rect x="17.5" y="13" width="4" height="6" rx="1.5"/><path d="M19.5 19c0 1.5-2 2.5-5 2.5"/></svg>',
  account: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>',
  admin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5h13L22 12v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6z"/></svg>',
  jobs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18"/></svg>',
  calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.5" width="18" height="17" rx="2"/><path d="M16 2.5v4M8 2.5v4M3 10h18"/></svg>',
  money: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/></svg>',
  ads: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11v2a1 1 0 0 0 1 1h3l5 4V6L7 10H4a1 1 0 0 0-1 1z"/><path d="M16 8.5a5 5 0 0 1 0 7M19 5.5a9 9 0 0 1 0 13"/></svg>',
  qa: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  next: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>',
  phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/></svg>',
  wa: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M17.5 14.4c-.3-.1-1.8-.9-2-1-.3-.1-.5-.1-.7.1-.2.3-.8 1-.9 1.2-.2.2-.3.2-.6.1-.3-.1-1.3-.5-2.4-1.5-.9-.8-1.5-1.8-1.7-2.1-.2-.3 0-.5.1-.6l.4-.5c.2-.2.2-.3.3-.5.1-.2 0-.4 0-.5l-.9-2.2c-.2-.6-.5-.5-.7-.5h-.6c-.2 0-.5.1-.8.4-.3.3-1 1-1 2.5s1.1 2.9 1.2 3.1c.1.2 2.1 3.2 5.1 4.5.7.3 1.3.5 1.7.6.7.2 1.4.2 1.9.1.6-.1 1.8-.7 2-1.4.2-.7.2-1.3.2-1.4-.1-.2-.3-.3-.6-.4zM12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2c-1.5 0-3-.4-4.3-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2z"/></svg>',
  mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  back: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
  map: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg>',
};

// ---------- data ----------
async function loadClients() {
  const { data, error } = await sb.from("clients").select("*").order("business_name");
  if (error) throw error;
  state.clients = data || [];
  const saved = store.get("foner.client");
  state.clientId = state.clients.find((c) => c.id === saved)?.id || state.clients[0]?.id || null;
}

async function loadCalls(force = false) {
  if (!state.clientId) return;
  if (!force && state.callsFor === state.clientId) return;
  const { data, error } = await sb
    .from("calls").select(LIST_COLS)
    .eq("client_id", state.clientId)
    .order("started_at", { ascending: false })
    .limit(400);
  if (error) throw error;
  state.calls = data || [];
  state.callsFor = state.clientId;
}

async function loadRequests(force = false) {
  if (!state.clientId) return;
  if (!force && state.requestsFor === state.clientId) return;
  const { data, error } = await sb
    .from("change_requests").select("*")
    .eq("client_id", state.clientId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw error;
  state.requests = data || [];
  state.requestsFor = state.clientId;
}

async function loadCRM(force = false) {
  if (!state.clientId) return;
  if (!force && state.crmFor === state.clientId) return;
  const since = new Date(Date.now() - 400 * 86400000).toISOString();
  const [cu, jo, ev] = await Promise.all([
    sb.from("customers").select("*").eq("client_id", state.clientId).order("created_at", { ascending: false }).limit(2000),
    sb.from("jobs").select("*").eq("client_id", state.clientId).order("created_at", { ascending: false }).limit(2000),
    sb.from("events").select("*").eq("client_id", state.clientId).gte("starts_at", since).order("starts_at").limit(3000),
  ]);
  if (cu.error || jo.error || ev.error) throw cu.error || jo.error || ev.error;
  state.customers = cu.data || [];
  state.jobs = jo.data || [];
  state.events = ev.data || [];
  if (invoicing()) await loadDocs();
  else { state.docs = []; state.docPays = []; }
  if (teamOn()) await loadWorkers();
  else state.workers = [];
  state.crmFor = state.clientId;
}

// Quotes and invoices. The browser only reads these; the `quotes` function does every change.
const invoicing = () => client()?.invoicing_enabled === true && !webOnly();
async function loadDocs() {
  const [d, p] = await Promise.all([
    sb.from("job_docs").select("*").eq("client_id", state.clientId).order("created_at", { ascending: false }).limit(1000),
    sb.from("job_payments").select("*").eq("client_id", state.clientId).order("created_at").limit(3000),
  ]);
  if (d.error || p.error) throw d.error || p.error;
  state.docs = d.data || [];
  state.docPays = p.data || [];
}

// Workers with their own login. The browser only reads these; the `team` function does every change.
const teamOn = () => client()?.team_enabled === true && !webOnly();
async function loadWorkers() {
  const { data, error } = await sb.from("workers").select("id,client_id,name,email,active,joined_at,invite_expires_at,created_at").eq("client_id", state.clientId).order("created_at");
  if (error) throw error;
  state.workers = data || [];
}

// Small write helpers that keep the local copy in step
async function save(table, id, patch) {
  const { data, error } = await sb.from(table).update(patch).eq("id", id).select().single();
  if (error) { toast(`Couldn't save: ${esc(error.message)}`); return null; }
  const list = state[table];
  const i = list.findIndex((x) => x.id === id);
  if (i >= 0) list[i] = data;
  return data;
}
async function create(table, row) {
  const { data, error } = await sb.from(table).insert({ client_id: state.clientId, ...row }).select().single();
  if (error) { toast(`Couldn't save: ${esc(error.message)}`); return null; }
  if (table === "events") { state.events.push(data); state.events.sort((a, b) => a.starts_at.localeCompare(b.starts_at)); }
  else state[table].unshift(data);
  return data;
}
async function remove(table, id) {
  const { error } = await sb.from(table).delete().eq("id", id);
  if (error) { toast(`Couldn't delete: ${esc(error.message)}`); return false; }
  state[table] = state[table].filter((x) => x.id !== id);
  return true;
}

function subscribe() {
  if (state.channel) { sb.removeChannel(state.channel); state.channel = null; }
  if (!state.clientId) return;
  state.channel = sb
    .channel(`calls-${state.clientId}`)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "calls", filter: `client_id=eq.${state.clientId}` }, (p) => {
      const row = p.new;
      if (!row || state.calls.some((c) => c.id === row.id)) return;
      state.calls.unshift(row);
      if (row.kind !== "silent") toast(`New ${webOnly() ? "enquiry" : "call"}: ${esc(displayName(row))}. <a href="#/calls/${row.id}">Open</a>`, 6000);
      // The database links the call to a customer and job a moment later
      setTimeout(async () => { await loadCRM(true).catch(() => {}); route(); }, 1500);
      route();
    })
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "calls", filter: `client_id=eq.${state.clientId}` }, (p) => {
      const i = state.calls.findIndex((c) => c.id === p.new.id);
      if (i >= 0) {
        const before = state.calls[i];
        const keep = { status: before.status, read_at: before.read_at };
        state.calls[i] = { ...before, ...p.new };
        if (p.new.status === undefined) Object.assign(state.calls[i], keep);
        if (LIST_COLS.split(",").some((k) => k in p.new && JSON.stringify(p.new[k]) !== JSON.stringify(before[k]))) liveRefresh();
      }
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "customers", filter: `client_id=eq.${state.clientId}` }, (p) => liveRow("customers", p))
    .on("postgres_changes", { event: "*", schema: "public", table: "jobs", filter: `client_id=eq.${state.clientId}` }, (p) => liveRow("jobs", p))
    .on("postgres_changes", { event: "*", schema: "public", table: "events", filter: `client_id=eq.${state.clientId}` }, (p) => liveRow("events", p))
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "change_requests", filter: `client_id=eq.${state.clientId}` }, (p) => {
      const i = state.requests.findIndex((r) => r.id === p.new.id);
      if (i >= 0) { state.requests[i] = p.new; if (location.hash.startsWith("#/agent")) route(); }
    })
    .subscribe((status) => {
      if (status === "SUBSCRIBED") {
        // After a dropped connection (phone asleep, wifi change) anything missed is fetched again
        if (state.wasLive) Promise.all([loadCalls(true), loadCRM(true)]).then(liveRefresh).catch(() => {});
        state.wasLive = true;
      }
    });
}

// Apply a live change to customers, jobs or events, then redraw once it's safe to
function liveRow(table, p) {
  const list = state[table];
  if (!Array.isArray(list)) return;
  if (p.eventType === "DELETE") {
    const id = p.old?.id;
    if (!id || !list.some((x) => x.id === id)) return;
    state[table] = list.filter((x) => x.id !== id);
    if (table === "customers") { state.jobs = state.jobs.filter((j) => j.customer_id !== id); state.events = state.events.filter((e) => e.customer_id !== id); }
    if (table === "jobs") state.events = state.events.filter((e) => e.job_id !== id);
    return liveRefresh();
  }
  const row = p.new;
  if (!row?.id) return;
  const i = list.findIndex((x) => x.id === row.id);
  if (i >= 0) {
    if (Object.keys(row).every((k) => JSON.stringify(row[k]) === JSON.stringify(list[i][k]))) return; // our own save echoing back
    list[i] = { ...list[i], ...row };
  } else if (table === "events") {
    list.push(row); list.sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  } else list.unshift(row);
  liveRefresh();
}

// Redraw the current screen after a live change, but never while it would cost the user something:
// a sheet is open, they're typing, or a recording is playing. In those cases try again shortly.
let refreshTimer = null;
function liveRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(function tick() {
    const el = document.activeElement;
    const busy = document.querySelector(".scrim")
      || (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
      || [...document.querySelectorAll("audio")].some((a) => !a.paused);
    if (busy) { refreshTimer = setTimeout(tick, 2000); return; }
    route();
  }, 300);
}

const todo = () => state.calls.filter((c) => live(c) && c.status === "new" && c.kind !== "silent");

async function setHandled(id, handled) {
  const call = state.calls.find((c) => c.id === id);
  const prev = call?.status;
  if (call) call.status = handled ? "handled" : "new";
  route();
  const { error } = await sb.from("calls").update({ status: handled ? "handled" : "new" }).eq("id", id);
  if (error) {
    if (call) call.status = prev;
    route();
    toast("Couldn't update that call. Check your connection and try again.");
    return;
  }
  toast(handled
    ? `Marked as done. <button class="link" style="color:inherit" data-undo="${id}">Undo</button>`
    : "Moved back to your to-do list.", 5000);
}

// ---------- layout ----------
// Bottom tabs and side rail: Home, Customers (calls, jobs, customers), Calendar, Receptionist, Settings.
const CUST_VIEWS = ["calls", "jobs", "customers"];
const SETTINGS_PAGES = ["settings", "agent", "payments", "team", "billing", "account", "admin", "proclean", "qa", "ads", "more"];
// ProClean Direct (Chris) demo account: has its own page under Settings, for foner admins only.
const PROCLEAN_ID = "a1674334-c887-4cb5-97ae-57742a72c0e6";
const lastCustView = () => (CUST_VIEWS.includes(store.get("foner.custview")) ? store.get("foner.custview") : "calls");
// Customers get a Receptionist button of their own. foner admins reach it from Settings instead.
const agentTab = () => !webOnly() && !state.isAdmin;
const inSettings = (page) => SETTINGS_PAGES.includes(page) && !(page === "agent" && agentTab());
const navKey = (active) => webOnly() && ["calls", "website"].includes(active) ? active : CUST_VIEWS.includes(active) ? "customers" : inSettings(active) ? "settings" : ["money", "website"].includes(active) ? "home" : active;
function nav(active) {
  const n = unread().length;
  const items = webOnly() ? [
    ["home", "#/", "Home", I.home],
    ["calls", "#/calls", "Enquiries", I.mail],
    ["website", "#/website", "Website", I.globe],
    ["settings", "#/settings", "Settings", I.gear],
  ] : [
    ["home", "#/", "Home", I.home],
    ["customers", `#/${lastCustView()}`, "Customers", I.account],
    ["calendar", "#/calendar", "Calendar", I.calendar],
    ...(agentTab() ? [["agent", "#/agent", "Receptionist", I.agent]] : []),
    ["settings", "#/settings", "Settings", I.gear],
  ];
  const cur = navKey(active);
  const link = ([k, href, label, icon]) =>
    `<a href="${href}" ${k === cur ? 'aria-current="page"' : ""}>${icon}<span>${label}</span>${
      k === (webOnly() ? "calls" : "customers") && n ? `<span class="dot" aria-label="${n} unread">${n}</span>` : ""
    }</a>`;
  return {
    rail: `<nav class="rail" aria-label="Main">${items.map(link).join("")}<div class="foot">Need a hand? <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a></div></nav>`,
    tabs: `<nav class="tabs" aria-label="Main">${items.map(link).join("")}</nav>`,
  };
}

// Calls | Jobs | Customers switch at the top of each list, with that page's own button beside it.
function custSwitch(cur, extra = "") {
  const opts = [["calls", "Calls"], ["jobs", "Jobs"], ["customers", "Customers"]];
  const n = unread().length;
  return `<div class="page-head seg-head"><nav class="seg" aria-label="Customers">${opts.map(([k, l]) =>
    `<a href="#/${k}" ${k === cur ? 'aria-current="page"' : ""}>${l}${k === "calls" && n ? ` <span class="seg-n">${n}</span>` : ""}</a>`).join("")}</nav>${extra}</div>`;
}

function topbar() {
  const c = client();
  const switcher = state.clients.length > 1
    ? `<label class="sr-only" for="biz">Business</label><select id="biz" class="biz-select" style="margin-left:auto">${state.clients
        .map((x) => `<option value="${x.id}" ${x.id === state.clientId ? "selected" : ""}>${esc(x.business_name)}</option>`).join("")}</select>`
    : `<span class="biz">${esc(c?.business_name || "")}</span>`;
  return `<header class="topbar">
    <a href="#/" aria-label="foner home"><img class="logo logo-light" src="icons/logo-light.png" alt="foner" width="93" height="24"><img class="logo logo-dark" src="icons/logo-dark.png" alt="foner" width="93" height="24"></a>
    ${switcher}
  </header>`;
}

function shell(active, inner, { bare = false } = {}) {
  const n = nav(active);
  if (!bare && active !== "settings" && inSettings(active)) inner = `<a class="back" href="#/settings">${I.back}Settings</a>${inner}`;
  if (!bare && (active === "money" || (active === "website" && !webOnly()))) inner = `<a class="back" href="#/">${I.back}Home</a>${inner}`;
  return `<div class="shell">${topbar()}${n.rail}<main id="main">${bare ? inner : `<div class="page">${inner}</div>`}</main>${n.tabs}</div>`;
}

// ---------- views ----------
function callRow(c, current) {
  const isNew = c.status === "new" && c.kind !== "silent";
  const isUnread = !c.read_at && c.kind !== "silent";
  return `<a class="card call k-${c.kind} ${isNew ? "is-new" : "is-handled"} ${isUnread ? "is-unread" : ""}" href="#/calls/${c.id}" ${current ? 'aria-current="true"' : ""}>
    <span class="stripe" aria-hidden="true"></span>
    <span class="body">
      <span class="name" style="display:block">${isUnread ? '<span class="unread-dot" aria-hidden="true"></span>' : ""}${esc(displayName(c))}${isUnread ? '<span class="sr-only"> (unread)</span>' : ""}${isNew ? '<span class="sr-only"> (to do)</span>' : ""}</span>
      <span class="what" style="display:block">${esc(whatLine(c))}</span>
      ${c.address ? `<span class="where" style="display:block">${esc(shortAddress(c.address))}</span>` : ""}
    </span>
    <span class="side">
      <span class="when">${ago(c.started_at)}</span>
      <span class="chip k-${c.kind}">${kindLabel(c)}</span>
    </span>
  </a>`;
}

function ticket(c) {
  const num = numberOf(c);
  const wa = waLink(num);
  return `<article class="card ticket k-${c.kind}">
    <div class="top">
      <a class="open" href="#/calls/${c.id}"><div class="name">${esc(displayName(c))}</div>
      <div class="meta">${esc(whatLine(c))}${c.address ? `<br>${esc(shortAddress(c.address))}` : ""}</div></a>
      <div style="display:grid;justify-items:end;gap:6px"><span class="chip k-${c.kind}">${kindLabel(c)}</span><span class="muted small">${ago(c.started_at)}</span></div>
    </div>
    ${c.notes ? `<p class="small" style="color:var(--ink-2)">${esc(c.notes)}</p>` : ""}
    <div class="acts">
      ${num ? `<a class="btn primary" href="tel:${digits(num)}">${I.phone}Call ${esc(firstName(c.caller_name) || prettyNumber(num))}</a>` : `<a class="btn" href="#/calls/${c.id}">Open ${webOnly() ? "enquiry" : "call"}</a>`}
      ${wa ? `<a class="btn whatsapp icon" href="${wa}" target="_blank" rel="noopener" aria-label="WhatsApp ${esc(displayName(c))}">${I.wa}</a>` : ""}
      ${!webOnly() && c.job_id && jobById(c.job_id) && jobById(c.job_id).quote_amount == null ? `<button class="btn icon price-ico" data-price="${c.job_id}" aria-label="Add price for ${esc(displayName(c))}">£</button>` : ""}
      <button class="btn icon" data-done="${c.id}" aria-label="Mark ${esc(displayName(c))} as done">${I.check}</button>
    </div>
  </article>`;
}

function viewHome() {
  const c = client();
  const list = todo();
  const n = list.length;
  const allTime = state.homePeriod !== "month";
  const ms = monthStart();
  const month = state.calls.filter((x) => live(x) && (allTime || new Date(x.started_at) >= ms));
  const answered = month.filter((x) => x.kind !== "silent" && !isWeb(x));
  const enquiries = month.filter((x) => x.kind === "enquiry").length;
  const messages = month.filter((x) => x.kind === "message").length;
  const mins = Math.ceil(month.reduce((s, x) => s + (x.duration_secs || 0), 0) / 60);
  const daysIn = Math.max(0, Math.round((new Date(`${todayKey()}T12:00:00Z`) - new Date(`${dayKey(new Date(c?.created_at || Date.now()))}T12:00:00Z`)) / 86400000));
  const sinceTxt = daysIn === 0 ? "You joined today" : `${daysIn} ${daysIn === 1 ? "day" : "days"} since you joined`;
  const plan = c?.plan_minutes || 60;
  const pct = Math.min(100, Math.round((mins / plan) * 100));
  const people = n === 1 ? "person" : "people";
  const head = n
    ? `<span class="n">${n}</span>${people} to get back to`
    : "You're all caught up";

  const tickets = n
    ? `<div class="list tickets">${list.slice(0, 6).map(ticket).join("")}</div>${n > 6 ? `<p style="margin-top:10px"><a href="#/calls">See all ${n} ${webOnly() ? "enquiries" : "calls"} to do</a></p>` : ""}`
    : `<div class="card empty"><h3>Nothing waiting</h3><p>${webOnly() ? "When someone fills in the form on your website, they show up here with a button to ring them straight back." : `When ${esc(c?.details?.receptionist_name || "your receptionist")} takes a call, the caller shows up here with a button to ring them straight back.`}</p></div>`;

  if (webOnly()) {
    return shell("home", `
    <section class="band"><div class="band-inner">
      <p class="hello">${greeting()}${c?.owner_name ? `, ${esc(c.owner_name)}` : ""}</p>
      <h1 class="headline">${head}</h1>
    </div></section>
    <div class="page lift">
      ${tickets}
      <div id="web-home"></div>
      <section class="section" id="wx-card" aria-labelledby="wx-h"></section>
    </div>`, { bare: true });
  }

  // Money (jobs that started from a foner call): all time by default, or just this month
  const mk = todayKey().slice(0, 7);
  const inScope = (k) => !!k && (allTime || String(k).startsWith(mk));
  const fj = state.jobs.filter((j) => j.from_foner);
  const wonM = fj.filter((j) => inScope(j.won_at));
  const quotedM = fj.filter((j) => inScope(j.quoted_at));
  const wonSum = wonM.reduce((s, j) => s + jobValue(j), 0);
  const quotedSum = quotedM.reduce((s, j) => s + Number(j.quote_amount || 0), 0);
  const value = `<a class="value-line money-link" href="#/money">
      <span><strong>${gbp(wonSum)}</strong> won and <strong>${gbp(quotedSum)}</strong> quoted from foner calls ${allTime ? "in total" : "this month"}</span>${I.next}</a>`;

  // Today: bookings and quotes to chase
  const tk = todayKey();
  const todays = state.events.filter((e) => !e.done && eventDays(e).includes(tk) && e.kind !== "callback");
  const chase = state.events.filter((e) => !e.done && e.kind === "callback" && eventDays(e)[0] <= tk);
  const todayHtml = todays.length || chase.length ? `<section class="section" aria-labelledby="t-h" style="margin-top:0">
      <div class="section-head"><h2 id="t-h">Today</h2><a href="#/calendar">Calendar</a></div>
      <div class="list">${[...todays, ...chase].map((e) => eventCard(e, { showDay: e.kind === "callback" && eventDays(e)[0] < tk })).join("")}</div>
    </section>` : "";

  return shell("home", `
    <section class="band"><div class="band-inner">
      <p class="hello">${greeting()}${c?.owner_name ? `, ${esc(c.owner_name)}` : ""}</p>
      <h1 class="headline">${head}</h1>
    </div></section>
    <div class="page lift">
      ${tickets}
      <div style="margin-top:26px">${todayHtml}</div>
      <section class="section" aria-labelledby="m-h">
        <div class="section-head"><h2 id="m-h">${allTime ? "All time" : "This month"}</h2><a href="#/money">More</a></div>
        <div class="filters" role="group" aria-label="Period" style="padding-bottom:10px">
          <button data-home-period="all" aria-pressed="${allTime}">All time</button>
          <button data-home-period="month" aria-pressed="${!allTime}">This month</button>
        </div>
        ${allTime ? `<p class="muted small" style="margin:-2px 0 10px">${sinceTxt}</p>` : ""}
        <div class="card month">
          <div class="row">
            <div><div class="num">${wonM.length}</div><div class="lbl">jobs won</div></div>
            <div><div class="num">${answered.length}</div><div class="lbl">calls answered</div></div>
            <div><div class="num">${enquiries}</div><div class="lbl">new enquiries</div></div>
            <div><div class="num">${messages}</div><div class="lbl">messages</div></div>
          </div>
          ${allTime
            ? `<div class="small"><span>${mins} ${mins === 1 ? "minute" : "minutes"} of calls taken so far</span></div>`
            : `<div>
            <div class="small" style="display:flex;justify-content:space-between;margin-bottom:6px"><span>${mins} of ${plan} minutes used</span><span class="muted">${esc(c?.plan_name || "")} plan</span></div>
            <div class="meter ${mins > plan ? "over" : ""}" role="img" aria-label="${mins} of ${plan} minutes used"><span style="width:${pct}%"></span></div>
          </div>`}
          ${value}
        </div>
      </section>
      <div id="web-home"></div>
    </div>`, { bare: true });
}

function filteredCalls() {
  const q = state.query.trim().toLowerCase();
  return state.calls.filter((c) => {
    if (state.filter === "hidden") { if (!c.hidden_reason) return false; }
    else if (c.hidden_reason) return false;
    if (state.filter === "todo" && !(c.status === "new" && c.kind !== "silent")) return false;
    if (state.filter === "unread" && (c.read_at || c.kind === "silent")) return false;
    if (state.filter === "enquiry" && c.kind !== "enquiry") return false;
    if (state.filter === "message" && c.kind !== "message") return false;
    if (state.filter === "no_details" && c.kind !== "no_details") return false;
    if (state.filter === "website" && !isWeb(c)) return false;
    if (state.filter === "all" && c.kind === "silent") return false;
    if (!q) return true;
    return [c.caller_name, c.address, c.caller_number, c.caller_id_number, c.service, c.title, c.notes, c.caller_email]
      .some((v) => String(v || "").toLowerCase().includes(q));
  });
}

function callsListHtml(currentId) {
  const nHidden = state.calls.filter((c) => c.hidden_reason).length;
  const web = webOnly();
  const f = web ? [["todo", `To do (${todo().length})`], ["unread", `Unread (${unread().length})`], ["all", "All"]] : [["todo", `To do (${todo().length})`], ["unread", `Unread (${unread().length})`], ["all", "All"], ["enquiry", "Enquiries"], ["message", "Messages"], ["no_details", "No details"]];
  if (!web && state.calls.some(isWeb)) f.splice(4, 0, ["website", "Website forms"]);
  if (nHidden || state.filter === "hidden") f.push(["hidden", `Spam and tests (${nHidden})`]);
  const list = filteredCalls();
  let lastDay = "", rows = "";
  for (const c of list) {
    const d = dayLabel(c.started_at);
    if (d !== lastDay) { rows += `<h3 class="day">${d}</h3>`; lastDay = d; }
    rows += callRow(c, c.id === currentId);
  }
  const empty = state.filter === "todo"
    ? `<div class="card empty"><h3>You're all caught up</h3><p>Every ${web ? "enquiry" : "call"} has been dealt with. <button class="link" data-filter="all">Show all ${web ? "enquiries" : "calls"}</button></p></div>`
    : `<div class="card empty"><h3>No ${web ? "enquiries" : "calls"} match</h3><p>Try a different filter or search.</p></div>`;
  return `
    ${web ? '<h1 style="margin-bottom:14px">Enquiries</h1>' : `${custSwitch("calls")}<h1 class="sr-only">Calls</h1>`}
    <label class="sr-only" for="q">Search ${web ? "enquiries" : "calls"}</label>
    <input id="q" class="search" type="search" placeholder="Search name, address, number or job" value="${esc(state.query)}" autocomplete="off">
    <div class="filters" role="group" aria-label="Show">${f.map(([k, l]) => `<button data-filter="${k}" aria-pressed="${state.filter === k}">${l}</button>`).join("")}</div>
    <div class="list" id="call-list">${rows || empty}</div>`;
}

function viewCalls() {
  if (desktop.matches) {
    return shell("calls", `<div class="split"><div class="pane">${callsListHtml(null)}</div>
      <div class="pane"><div class="empty" style="margin-top:12vh">${webOnly() ? "<h3>Pick an enquiry</h3><p>Choose one on the left to see what they asked for and ring them.</p>" : "<h3>Pick a call</h3><p>Choose a call on the left to see the details, play it back and ring them.</p>"}</div></div></div>`, { bare: true });
  }
  return shell("calls", callsListHtml(null));
}

// "The receptionist heard: …" for fields the owner has since changed
function originalHeard(c) {
  const o = c.original_details || {};
  const labels = { caller_name: "Name", caller_number: "Number", address: "Address", caller_email: "Email", service: "Job", quote_method: "Quote by", visit_preference: "Visit days", notes: "Notes" };
  const rows = Object.entries(labels).filter(([k]) => String(o[k] || "") !== String(c[k] || ""))
    .map(([k, l]) => `${l}: ${o[k] ? esc(o[k]) : "(blank)"}`);
  return rows.length ? ` Originally heard: ${rows.join("; ")}.` : "";
}

async function viewCallDetail(id) {
  const { data: c, error } = await sb.from("calls").select("*").eq("id", id).maybeSingle();
  if (error) {
    console.error(error);
    return shell("calls", `<a class="back" href="#/calls">${I.back}${webOnly() ? "Enquiries" : "Calls"}</a><div class="card empty" role="alert"><h3>Couldn't load this ${webOnly() ? "enquiry" : "call"}</h3><p>Check your connection, then <button class="link" data-retry="1">try again</button>.</p></div>`);
  }
  if (!c) {
    return shell("calls", `<a class="back" href="#/calls">${I.back}${webOnly() ? "Enquiries" : "Calls"}</a><div class="card empty"><h3>${webOnly() ? "Enquiry" : "Call"} not found</h3><p>It may belong to a different business, or the link is out of date.</p></div>`);
  }
  if (c.client_id !== state.clientId && state.clients.some((x) => x.id === c.client_id)) {
    state.clientId = c.client_id; store.set("foner.client", c.client_id);
    await loadCalls(true); subscribe();
  }
  const local = state.calls.find((x) => x.id === id);
  if (local) { c.status = local.status; c.read_at = local.read_at ?? c.read_at; }
  if (!c.read_at && c.kind !== "silent") {
    // Opening a call marks it read
    c.read_at = new Date().toISOString();
    if (local) local.read_at = c.read_at;
    sb.from("calls").update({ read_at: c.read_at }).eq("id", id).then(() => {});
  }
  await loadCRM();
  const { data: notes } = await sb.from("call_notes").select("*").eq("call_id", id).order("created_at");
  const biz = client();
  const num = numberOf(c);
  const wa = waLink(num);
  const isNew = c.status === "new";
  const facts = [
    ["Name", c.caller_name && esc(c.caller_name)],
    ["Number", num && `<a href="tel:${digits(num)}">${esc(prettyNumber(num))}</a>${num !== c.caller_number ? ' <span class="muted small">(caller ID)</span>' : ""}`],
    ["Address", c.address && `${esc(c.address)} <a class="small" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(c.address)}" target="_blank" rel="noopener">Map</a>`],
    ["Email", c.caller_email && `<a href="mailto:${esc(c.caller_email)}">${esc(c.caller_email)}</a>`],
    ["Job", c.service && esc(cap(c.service))],
    ["Quote by", c.quote_method && esc(c.quote_method)],
    ["Visit days", c.visit_preference && esc(c.visit_preference)],
    ["Notes", c.notes && esc(c.notes)],
  ].filter(([, v]) => v);

  const transcript = (c.transcript || []).map((m) => {
    const t = `${Math.floor(m.t / 60)}:${String(m.t % 60).padStart(2, "0")}`;
    const who = m.role === "caller" ? "Caller" : esc(biz?.details?.receptionist_name || "Receptionist");
    return `<div class="bubble ${m.role}"><span class="t">${who}, ${t}</span>${esc(m.text.replace(/^\[[a-z ]+\]\s*/i, ""))}</div>`;
  }).join("");

  const detail = `
    <div class="back-row"><a class="back" href="#/calls">${I.back}${webOnly() ? "Enquiries" : "Calls"}</a>
      ${c.kind !== "silent" ? `<button class="btn ghost small" data-unread="${c.id}">Mark as unread</button>` : ""}</div>
    ${c.hidden_reason ? `<div class="err-box" style="margin-bottom:12px">Hidden as ${c.hidden_reason === "spam" ? "spam" : webOnly() ? "a test" : "a test call"}. It doesn't appear in your lists or figures.</div>` : ""}
    <div class="detail-head">
      <div><span class="chip k-${c.kind}">${kindLabel(c)}</span></div>
      <h1>${esc(displayName(c))}</h1>
      ${c.title ? `<p class="title">${esc(c.title)}</p>` : ""}
      <p class="when">${longFmt.format(new Date(c.started_at))}${isWeb(c) ? ", sent through your website" : `, ${dur(c.duration_secs)}${c.ended_reason ? `. ${esc(c.ended_reason)}.` : ""}`}</p>
    </div>
    <div class="actions">
      ${num ? `<a class="btn primary" href="tel:${digits(num)}">${I.phone}Call ${esc(prettyNumber(num))}</a>` : ""}
      ${wa ? `<a class="btn whatsapp" href="${wa}" target="_blank" rel="noopener">${I.wa}WhatsApp</a>` : ""}
      ${c.caller_email ? `<a class="btn" href="mailto:${esc(c.caller_email)}">${I.mail}Email</a>` : ""}
      ${num ? `<button class="btn" data-copy="${esc(num)}">${I.copy}Copy number</button>` : ""}
    </div>
    ${webOnly() ? "" : jobPanelForCall(c)}
    ${c.kind !== "silent" ? `<section class="section"><div class="section-head"><h2>Details</h2>${webOnly() ? "" : `<button class="btn ghost small" data-edit-call="${c.id}">${facts.length ? "Edit" : "Add details"}</button>`}</div>
      ${facts.length ? `<dl class="card facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>` : `<div class="card panel-pad"><p class="muted small">No details were taken on this call.</p></div>`}
      ${c.details_edited_at ? `<p class="muted small" style="margin-top:8px">Corrected by you ${ago(c.details_edited_at)}.${originalHeard(c)}</p>` : ""}</section>` : ""}
    ${c.summary ? `<section class="section"><div class="section-head"><h2>${isWeb(c) ? "Their message" : "What happened"}</h2></div><div class="card summary">${esc(c.summary)}</div></section>` : ""}
    ${isWeb(c) ? "" : `<section class="section">
      <div class="section-head"><h2>Recording</h2></div>
      <div class="card panel-pad" id="audio-box"><button class="btn" data-audio="${c.id}">${I.play}Play recording</button></div>
    </section>`}
    ${transcript ? `<section class="section"><details class="card fold"><summary>Full transcript ${I.chev}</summary>
      <div class="transcript">${transcript}${c.ended_reason ? `<p class="ended">${esc(c.ended_reason)}</p>` : ""}</div></details></section>` : ""}
    <section class="section" aria-labelledby="n-h">
      <div class="section-head"><h2 id="n-h">Your notes</h2></div>
      <div class="card notes">
        ${(notes || []).map((n) => `<div class="note"><p>${esc(n.body)}</p><p class="by">${esc(n.author_email)}, ${ago(n.created_at)}</p></div>`).join("") || '<p class="muted small">Jot down what happened next, for example "Quoted £650, chasing Friday".</p>'}
        <form class="stack" data-note="${c.id}">
          <label class="sr-only" for="note-body">Add a note</label>
          <textarea id="note-body" name="body" placeholder="Add a note" required maxlength="4000" style="min-height:72px"></textarea>
          <div><button class="btn small" type="submit">Save note</button></div>
        </form>
      </div>
    </section>
    ${isWeb(c) ? "" : `<p style="margin-top:22px" class="small">Did the receptionist handle this call wrong? <button class="link" data-suggest-call="${c.id}">Suggest a change</button></p>`}
    <section class="section tidy">
      ${c.hidden_reason
        ? `<p class="small">This ${isWeb(c) ? "form" : "call"} is hidden as ${c.hidden_reason === "spam" ? "spam" : "a test"}. <button class="link" data-hide="" data-call="${c.id}">Restore it</button></p>`
        : `<p class="small muted">Not a real enquiry? <button class="link" data-hide="spam" data-call="${c.id}">Mark as spam</button> or <button class="link" data-hide="test" data-call="${c.id}">mark as a test${webOnly() ? "" : " call"}</button>. It's hidden from your lists and figures, and you can restore it.</p>`}
      ${state.isAdmin ? `<p class="small"><button class="link danger" data-del-call="${c.id}">Delete this ${webOnly() ? "enquiry" : "call"} permanently</button> <span class="muted">(admin only)</span></p>` : ""}
    </section>
    <div class="donebar">
      ${isNew
        ? `<button class="btn primary" data-done="${c.id}">${I.check}Mark as done</button>`
        : `<button class="btn done" data-undone="${c.id}">${I.check}Done${c.handled_at ? `, ${ago(c.handled_at).toLowerCase()}` : ""}. Move back to to-do</button>`}
    </div>`;

  if (desktop.matches) {
    return shell("calls", `<div class="split"><div class="pane">${callsListHtml(id)}</div><div class="pane">${detail}</div></div>`, { bare: true });
  }
  return shell("calls", detail);
}

// ---------- opening line ----------
// Same rules as the set-greeting function: 10-250 characters, says it's an AI, no { }.
function greetingProblem(g) {
  if (g.length < 10) return "That's too short. Say who they've reached and that it's an AI assistant.";
  if (g.length > 250) return "Keep it under 250 characters so callers aren't waiting.";
  if (!/\bA\.?I\b/i.test(g)) return "It needs to tell callers they're speaking to an AI, e.g. \"This is Alex, our AI assistant.\"";
  if (/[{}]/.test(g)) return "Please leave out curly brackets { }.";
  return "";
}
function greetingSection(c) {
  const g = c?.greeting || "";
  return `<section class="section" aria-labelledby="g-h">
      <div class="section-head"><h2 id="g-h">Opening line</h2></div>
      <div class="card"><div class="setting">
        <div class="row"><span class="k">What callers hear first</span><button class="btn ghost small" data-greeting-edit="1">Change</button></div>
        <p class="v">${g ? `“${esc(g)}”` : '<span class="muted">Not set</span>'}</p></div></div>
      <p class="muted small" style="margin-top:8px">Changes go live straight away, from the next call.</p>
    </section>`;
}
function editGreeting() {
  const c = client();
  openSheet({
    title: "Change your opening line",
    intro: "Callers hear this word for word when the call is answered. Keep it short, say who they've reached, and say it's an AI assistant.",
    body: `<label class="field" for="gr">Opening line
        <span class="hint">For example: You've reached Smith Roofing. This is Alex, our AI assistant. How can I help?</span></label>
      <textarea id="gr" name="greeting" required minlength="10" maxlength="250">${esc(c?.greeting || "")}</textarea>`,
    submit: "Save and go live",
    onSubmit: async (fd) => {
      const greeting = String(fd.get("greeting") || "").replace(/\s+/g, " ").trim();
      const problem = greetingProblem(greeting);
      if (problem) { toast(esc(problem), 5000); return false; }
      const { data, error } = await sb.functions.invoke("set-greeting", { body: { client_id: state.clientId, greeting } });
      if (error) {
        let msg = "";
        try { msg = (await error.context?.json())?.error || ""; } catch { /* ignore */ }
        toast(esc(msg || "Couldn't save that. Check your connection and try again."), 5000);
        return false;
      }
      if (c) c.greeting = greeting;
      const { data: rq } = await sb.from("change_requests").select("*").eq("client_id", state.clientId).order("created_at", { ascending: false }).limit(1);
      if (rq?.[0]) state.requests.unshift(rq[0]);
      toast(data?.status === "live" ? "Done. Callers will hear your new opening line from the next call." : "Saved. foner will update your receptionist shortly.", 5000);
      route();
      return true;
    },
  });
}

// ---------- voice picker ----------
const VOICES = [
  { key: "georgia", name: "Georgia", gender: "Female", blurb: "Warm and friendly" },
  { key: "jodi", name: "Jodi", gender: "Female", blurb: "Clear and British" },
  { key: "cora", name: "Cora", gender: "Female", blurb: "Clear and polished" },
  { key: "sarah", name: "Sarah", gender: "Female", blurb: "Professional" },
  { key: "jessica", name: "Jessica", gender: "Female", blurb: "Calm and steady" },
  { key: "ollie", name: "Ollie", gender: "Male", blurb: "Natural and relaxed" },
  { key: "archer", name: "Archer", gender: "Male", blurb: "Conversational" },
  { key: "nathaniel", name: "Nathaniel", gender: "Male", blurb: "Natural and stylish" },
  { key: "alyx", name: "Alyx", gender: "Male", blurb: "Vibrant and expressive" },
  { key: "james", name: "James", gender: "Male", blurb: "Professional British" },
  { key: "benedict", name: "Benedict", gender: "Male", blurb: "Smooth and polished" },
];
const voiceUrl = (key) => `${SUPABASE_URL}/storage/v1/object/public/voice-samples/${key}.mp3`;
let voiceAudio = null, voicePlaying = null;
function voiceCard(v, chosen) {
  const on = chosen === v.key;
  return `<div class="voice${on ? " on" : ""}">
    <button class="btn icon voice-play" type="button" data-voice-play="${v.key}" aria-label="Play ${esc(v.name)}">${I.play || "&#9658;"}</button>
    <div class="voice-name"><strong>${esc(v.name)}</strong><span class="muted small">${esc(v.blurb)}</span></div>
    ${on ? '<span class="chip st-done">Your voice</span>' : `<button class="btn small" type="button" data-voice-pick="${v.key}">Use this voice</button>`}
  </div>`;
}
function voiceSection(c) {
  const chosen = c?.chosen_voice || null;
  const group = (g) => `<h3 class="voice-group">${g} voices</h3><div class="card">${VOICES.filter((v) => v.gender === g).map((v) => voiceCard(v, chosen)).join("")}</div>`;
  return `<section class="section" aria-labelledby="v-h">
      <div class="section-head"><h2 id="v-h">Choose a voice</h2></div>
      <p class="muted small" style="margin-bottom:10px">Tap play to hear each voice say your greeting. Pick one and your receptionist switches to it straight away.</p>
      ${group("Female")}${group("Male")}
    </section>`;
}
function playVoice(key, btn) {
  if (voiceAudio) { voiceAudio.pause(); document.querySelectorAll(".voice-play.playing").forEach((b) => b.classList.remove("playing")); }
  if (voicePlaying === key) { voicePlaying = null; return; }
  voicePlaying = key;
  voiceAudio = new Audio(voiceUrl(key));
  btn.classList.add("playing");
  const done = () => { btn.classList.remove("playing"); if (voicePlaying === key) voicePlaying = null; };
  voiceAudio.addEventListener("ended", done);
  voiceAudio.addEventListener("error", () => { done(); toast("Couldn't play that sample. Try again."); });
  voiceAudio.play().catch(() => { done(); toast("Couldn't play that sample. Try again."); });
}
async function pickVoice(key, btn) {
  const v = VOICES.find((x) => x.key === key);
  if (!v) return;
  if (!confirm(`Switch your receptionist to ${v.name} now? Callers will hear the new voice from the next call.`)) return;
  btn.disabled = true;
  btn.textContent = "Switching…";
  let status = null;
  try {
    const { data, error } = await sb.functions.invoke("set-voice", { body: { client_id: state.clientId, voice: key } });
    if (error) {
      let msg = "";
      try { msg = (await error.context?.json())?.error || ""; } catch { /* ignore */ }
      if (msg) { btn.disabled = false; btn.textContent = "Use this voice"; toast(esc(msg)); return; }
      throw error;
    }
    status = data?.status;
  } catch {
    // Couldn't reach the switcher: fall back to asking foner to do it.
    const { error } = await sb.rpc("choose_voice", { p_client_id: state.clientId, p_voice: key });
    if (error) { btn.disabled = false; btn.textContent = "Use this voice"; toast("Couldn't save that. Check your connection and try again."); return; }
    status = "requested";
  }
  const c = client(); if (c) c.chosen_voice = key;
  const { data } = await sb.from("change_requests").select("*").eq("client_id", state.clientId).order("created_at", { ascending: false }).limit(1);
  if (data?.[0]) state.requests.unshift(data[0]);
  toast(status === "live" ? `Done. Your receptionist now speaks as ${v.name}.` : `${v.name} chosen. foner will switch your receptionist over shortly.`, 5000);
  route();
}

function viewAgent() {
  const c = client();
  const d = c?.details || {};
  const rn = d.receptionist_name || "Your receptionist";
  const settings = [
    ["services", "Services it talks about", d.services],
    ["areas", "Areas you cover", d.areas],
    ["flags", "Calls it flags to you", d.flags],
    ["never_says", "Things it never does", d.never_says],
    ["hours", "When it answers", d.hours],
    ["notifications", "Call summaries are emailed to", c?.notification_email],
  ];
  const reqs = state.requests.map((r) => `<div class="req">
      <div class="row"><strong>${r.kind === "agent_behaviour" ? "How calls are handled" : r.kind === "voice" ? "Voice" : r.kind === "greeting" ? "Opening line" : esc(sectionLabel(r.section))}</strong><span class="chip st-${r.status}">${STATUS[r.status]}</span></div>
      <p class="msg">${esc(r.message)}</p>
      ${r.admin_reply ? `<p class="reply">${esc(r.admin_reply)}</p>` : ""}
      <p class="muted small">${ago(r.created_at)}${r.call_id ? ` from <a href="#/calls/${r.call_id}">a call</a>` : ""}</p>
    </div>`).join("");

  return shell("agent", `
    <h1 style="margin-bottom:14px">Receptionist</h1>
    <div class="card agent-hero">
      <p class="muted small">${esc(rn)} answers on</p>
      <p class="num">${esc(c?.ai_number || "Number being set up")}</p>
      <p class="small" style="color:var(--ink-2)">Divert the calls you miss to this number and ${esc(rn)} picks them up. It takes the caller's details and never gives prices or confirms bookings.</p>
    </div>
    <section class="section" aria-labelledby="s-h">
      <div class="section-head"><h2 id="s-h">What it knows</h2></div>
      <div class="card">${settings.map(([k, label, v]) => `<div class="setting">
        <div class="row"><span class="k">${label}</span><button class="btn ghost small" data-change="${k}">Change</button></div>
        <p class="v">${v ? esc(v) : '<span class="muted">Not set</span>'}</p></div>`).join("")}</div>
      <p class="muted small" style="margin-top:8px">Changes are checked by foner before they go live, so nothing reaches your callers by accident. You'll see progress below.</p>
    </section>
    ${greetingSection(c)}
    ${voiceSection(c)}
    <section class="section" aria-labelledby="b-h">
      <div class="section-head"><h2 id="b-h">Tell us how calls should go</h2></div>
      <form class="card panel-pad stack" id="behaviour-form">
        <label class="field" for="beh">What should ${esc(rn)} do differently?
          <span class="hint">Write it the way you'd tell a new member of staff.</span></label>
        <textarea id="beh" name="message" required maxlength="4000" placeholder="For example: if someone mentions a leak, tell them I'll call back the same day."></textarea>
        <div class="examples" aria-label="Ideas">
          <button type="button" data-example="Ask every caller how they heard about us.">Ask how they found us</button>
          <button type="button" data-example="Don't ask for an email address, just a phone number.">Skip the email question</button>
          <button type="button" data-example="Keep the greeting shorter.">Shorter greeting</button>
          <button type="button" data-example="Tell callers we're fully booked until next month.">We're booked up</button>
        </div>
        <div><button class="btn primary" type="submit">Send suggestion</button></div>
      </form>
    </section>
    <section class="section" aria-labelledby="h-h">
      <div class="section-head"><h2 id="h-h">Your requests</h2></div>
      <div class="card">${reqs || '<div class="empty"><p>Nothing sent yet. Anything you ask for shows here with its progress.</p></div>'}</div>
    </section>`);
}
function sectionLabel(k) {
  return ({ services: "Services", areas: "Areas covered", flags: "Calls it flags", never_says: "Things it never does", hours: "When it answers", notifications: "Where summaries go" })[k] || "Business details";
}

function viewAccount() {
  const c = client();
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  return shell("account", `
    <h1 style="margin-bottom:14px">Account</h1>
    <div class="card">
      <div class="setting"><span class="k">Signed in as</span><p class="v">${esc(state.email)}</p></div>
      <div class="setting"><span class="k">Business</span><p class="v">${esc(c?.business_name || "")}</p></div>
    </div>
    ${c?.push_enabled ? `<section class="section">
      <div class="section-head"><h2>Notifications</h2></div>
      <div class="card panel-pad stack" id="push-card"><p class="muted small">Checking this phone…</p></div>
    </section>` : ""}
    <section class="section">
      <div class="section-head"><h2>Put foner on your home screen</h2></div>
      <div class="card panel-pad"><p>${ios
        ? "In Safari, tap the Share button, then <strong>Add to Home Screen</strong>. foner then opens like an app."
        : "In Chrome, open the menu (three dots), then <strong>Add to Home screen</strong> or <strong>Install app</strong>. foner then opens like an app."}</p></div>
    </section>
    <section class="section">
      <div class="section-head"><h2>Change password</h2></div>
      <form class="card panel-pad stack" id="pw-form">
        <label class="field" for="pw1">New password <span class="hint">At least 8 characters.</span></label>
        <input id="pw1" class="input" type="password" name="pw" minlength="8" autocomplete="new-password" required>
        <div><button class="btn" type="submit">Update password</button></div>
      </form>
    </section>
    <section class="section">
      <div class="section-head"><h2>Help</h2></div>
      <div class="card panel-pad stack">
        <p>Questions about your ${webOnly() ? "website" : "receptionist"} or your account? Email <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> and Jake will get back to you.</p>
        <div><button class="btn" id="signout">Sign out</button></div>
      </div>
    </section>
    ${wxCredit()}`);
}

async function viewAdmin() {
  if (!state.isAdmin) { location.hash = "#/"; return ""; }
  const [{ data: reqs }, { data: members }, { data: alerts }] = await Promise.all([
    sb.from("change_requests").select("*, clients(business_name)").order("created_at", { ascending: false }).limit(100),
    sb.rpc("admin_member_activity"),
    // Failed payments, disputes, refunds and fraud warnings from Stripe. Empty if billing isn't switched on yet.
    sb.from("billing_alerts").select("*, clients(business_name)").is("resolved_at", null).order("created_at", { ascending: false }).limit(50),
  ]);
  const alertRow = (a) => `<div class="req"><div class="row"><strong>${esc(a.clients?.business_name || "Unknown business")}</strong><span class="chip st-pending">${esc(ALERT_LABEL[a.kind] || a.kind)}</span></div>
      <p class="small">${esc(a.detail || "")}</p>
      <p class="small muted">${ago(a.created_at)}. <a href="https://dashboard.stripe.com/search?query=${encodeURIComponent(String(a.stripe_object_id).split(":")[0])}" target="_blank" rel="noopener">Find in Stripe</a></p>
      <div><button class="btn small" data-alert-resolve="${a.id}">Mark as sorted</button></div></div>`;
  // "yesterday 22:49" / "15 min ago" / "on Wed, 21 Oct"
  const when = (t) => { if (!t) return ""; const a = ago(t); return /^(Just|Yesterday|\d)/.test(a) ? a.toLowerCase() : /^\d\d:\d\d$/.test(a) ? `today ${a}` : `on ${a}`; };
  const memberRow = (m) => {
    const isYou = m.email === state.email;
    let status, cls;
    if (!m.has_login) { status = "No login created yet"; cls = "st-declined"; }
    else if (!m.last_sign_in) { status = "Never signed in"; cls = "st-pending"; }
    else { status = m.signed_in_now ? "Signed in" : "Signed out"; cls = m.signed_in_now ? "st-done" : "st-declined"; }
    const lines = [];
    if (m.has_login && m.last_sign_in) lines.push(`Last signed in ${when(m.last_sign_in)}`);
    if (m.last_active) lines.push(`last used ${when(m.last_active)}`);
    if (m.has_login) lines.push(m.password_changed_at ? `password changed ${when(m.password_changed_at)}` : "still on temporary password");
    return `<div class="req"><div class="row"><strong>${esc(m.business_name)}</strong><span class="chip ${cls}">${status}</span></div>
      <p class="small">${esc(m.email)}${isYou ? ' <span class="muted">(you)</span>' : ""}</p>
      <p class="small muted">${lines.join(", ")}${lines.length ? "." : ""}</p></div>`;
  };
  const open = (reqs || []).filter((r) => r.status === "pending" || r.status === "in_progress");
  const closed = (reqs || []).filter((r) => !(r.status === "pending" || r.status === "in_progress")).slice(0, 20);
  const card = (r) => `<form class="req" data-req="${r.id}">
      <div class="row"><strong>${esc(r.clients?.business_name || "")}</strong><span class="chip st-${r.status}">${STATUS[r.status]}</span></div>
      <p class="small muted">${r.kind === "agent_behaviour" ? "How calls are handled" : r.kind === "voice" ? "Voice" : r.kind === "greeting" ? "Opening line" : esc(sectionLabel(r.section))}, from ${esc(r.created_by_email)}, ${ago(r.created_at)}${r.call_id ? `, <a href="#/calls/${r.call_id}">see call</a>` : ""}</p>
      <p class="msg">${esc(r.message)}</p>
      <label class="sr-only" for="rep-${r.id}">Reply to customer</label>
      <textarea id="rep-${r.id}" name="reply" placeholder="Reply the customer will see (optional)" style="min-height:64px">${esc(r.admin_reply || "")}</textarea>
      <div class="row" style="justify-content:flex-start;flex-wrap:wrap">
        <select name="status" class="input" style="width:auto;min-height:38px;padding:4px 10px">${Object.entries(STATUS).map(([k, l]) => `<option value="${k}" ${k === r.status ? "selected" : ""}>${l}</option>`).join("")}</select>
        <button class="btn small primary" type="submit">Save</button>
      </div>
    </form>`;
  return shell("admin", `
    <h1 style="margin-bottom:14px">Admin</h1>
    ${(alerts || []).length ? `<section class="section" style="margin-top:0">
      <div class="section-head"><h2>Billing alerts (${alerts.length})</h2></div>
      <div class="card">${alerts.map(alertRow).join("")}</div>
    </section>` : ""}
    <section class="section" ${(alerts || []).length ? "" : 'style="margin-top:0"'}>
      <div class="section-head"><h2>Client logins</h2></div>
      <div class="card">${(members || []).map(memberRow).join("") || '<div class="empty"><p>No client logins yet.</p></div>'}</div>
      <p class="muted small" style="margin-top:8px">Your own test logins count too, so sign out of a client's account after checking it.</p>
    </section>
    <section class="section">
      <div class="section-head"><h2>Open requests (${open.length})</h2></div>
      <div class="card">${open.map(card).join("") || '<div class="empty"><p>No open requests.</p></div>'}</div>
    </section>
    <section class="section">
      <div class="section-head"><h2>Import past calls</h2></div>
      <div class="card panel-pad stack">
        <p class="small">Pulls the last 30 days of phone calls from ElevenLabs for the business selected at the top. Calls already in the portal are skipped.</p>
        <div><button class="btn" id="import">Import for ${esc(client()?.business_name || "")}</button></div>
        <p class="small muted" id="import-out"></p>
      </div>
    </section>
    <section class="section">
      <div class="section-head"><h2>Recently closed</h2></div>
      <div class="card">${closed.map(card).join("") || '<div class="empty"><p>Nothing yet.</p></div>'}</div>
    </section>`);
}

// ProClean page (foner admin only): Chris's login, his demo calls and a way into his view.
async function viewProclean() {
  if (!state.isAdmin) { location.hash = "#/"; return ""; }
  const chris = state.clients.find((x) => x.id === PROCLEAN_ID);
  if (!chris) return shell("proclean", '<h1 style="margin-bottom:14px">ProClean</h1><div class="card empty"><p>The ProClean Direct account isn\'t there.</p></div>');
  const [{ data: members, error: mErr }, { data: calls, error: cErr }] = await Promise.all([
    sb.rpc("admin_member_activity"),
    sb.from("calls").select("*").eq("client_id", PROCLEAN_ID).order("started_at", { ascending: false }).limit(100),
  ]);
  const m = (members || []).find((x) => x.business_name === chris.business_name);
  const login = mErr || !m ? "Couldn't check his login." : !m.has_login ? "No login created yet." : !m.last_sign_in ? "Login ready, not signed in yet." : `Last signed in ${ago(m.last_sign_in)}.`;
  const list = cErr ? '<div class="card empty"><p>Couldn\'t load his calls. Reload to try again.</p></div>'
    : (calls || []).length ? calls.map((c) => callRow(c)).join("")
    : '<div class="card empty"><p>No calls yet.</p></div>';
  return shell("proclean", `
    <h1 style="margin-bottom:14px">ProClean</h1>
    <div class="card panel-pad stack">
      <p><strong>${esc(chris.business_name)}</strong> · Demo account</p>
      <p class="small">${esc(m?.email || "")}<br>${esc(login)}<br>Demo number ${esc(chris.ai_number || "not set")}</p>
      <div class="row" style="justify-content:flex-start;flex-wrap:wrap">
        <button class="btn primary" id="proclean-open">Open his portal</button>
        <button class="btn" id="proclean-import">Fetch missing calls</button>
      </div>
      <p class="small muted" id="proclean-out"></p>
    </div>
    <section class="section"><div class="section-head"><h2>His calls (${(calls || []).length})</h2></div>${list}</section>`);
}

// =====================================================================
// Call QA (foner admin only): the nightly qa-review function checks every call
// against the checklist and proposes fixes. Approve or reject each one with a
// reason (that's what the agents learn from); approved fixes go to qa-apply,
// which changes the agent on a branch, runs the test and merges only if it passes.
// =====================================================================
const QA_STATUS = { pending: ["To review", "st-pending"], approved: ["Approved, waiting to apply", "st-in_progress"], applying: ["Applying", "st-in_progress"], applied: ["Applied", "st-done"], rejected: ["Rejected", "st-declined"], failed: ["Couldn't apply", "st-lost"] };
const QA_CHANGE = { prompt: "Instructions", knowledge_base: "Knowledge base", workflow: "Call flow", data_collection: "Details collected", settings: "Settings", other: "Other" };
const QA_CHECK = ["", "Opening", "Call type", "Details", "Next step", "Answers", "Urgent and routing", "Conversation", "Ending", "Lost callers"];

async function viewQA() {
  if (!state.isAdmin) { location.hash = "#/"; return ""; }
  const [{ data: fixes, error }, { data: runs }] = await Promise.all([
    sb.from("qa_fixes").select("*").order("created_at", { ascending: false }).limit(60),
    sb.from("qa_runs").select("*").order("started_at", { ascending: false }).limit(1),
  ]);
  if (error) throw error;
  const ids = [...new Set((fixes || []).flatMap((f) => f.evidence_call_ids || []))];
  const [{ data: calls }, { data: reviews }] = ids.length ? await Promise.all([
    sb.from("calls").select("id,started_at,caller_name,kind,duration_secs,hidden_reason").in("id", ids),
    sb.from("qa_reviews").select("call_id,score,issues").in("call_id", ids),
  ]) : [{ data: [] }, { data: [] }];
  const callBy = Object.fromEntries((calls || []).map((c) => [c.id, c]));
  const revBy = Object.fromEntries((reviews || []).map((r) => [r.call_id, r]));
  const biz = (id) => state.clients.find((c) => c.id === id)?.business_name || "Unknown business";

  const evidence = (f, canMark) => (f.evidence_call_ids || []).map((id) => {
    const c = callBy[id], r = revBy[id];
    const issues = (r?.issues || []).filter((i) => i.agent_fault);
    return `<div class="qa-ev">
      <div class="row"><a href="#/calls/${id}">${c ? `${esc(c.caller_name || "Unknown caller")}, ${ago(c.started_at)}` : "Open call"}</a>${c?.hidden_reason === "test" ? '<span class="chip st-declined">Test call</span>' : ""}</div>
      ${issues.map((i) => `<p class="small"><strong>${esc(QA_CHECK[i.criterion] || "Issue")}:</strong> ${esc(i.what_happened)}${i.quote ? ` <span class="muted">“${esc(i.quote)}”</span>` : ""}</p>`).join("")}
      ${canMark && c?.hidden_reason !== "test" ? `<div><button type="button" class="link small" data-qa-test="${id}">This was a test call</button></div>` : ""}
    </div>`;
  }).join("");

  const test = (t) => t?.name ? `<div class="qa-block"><span class="k">Test it must pass</span>
      <p class="small"><strong>${esc(t.name)}</strong>: ${esc(t.scenario || "")}</p>
      ${(t.success_conditions || []).length ? `<ul class="small qa-list">${t.success_conditions.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}</div>` : "";

  const pendingCard = (f) => `<form class="req" data-qa-fix="${f.id}">
      <div class="row"><strong>${esc(biz(f.client_id))}: ${esc(f.title)}</strong><span class="chip ${QA_STATUS[f.status][1]}">${QA_STATUS[f.status][0]}</span></div>
      <p class="small muted">${esc(QA_CHANGE[f.change_type] || f.change_type)}, ${(f.evidence_call_ids || []).length} call${(f.evidence_call_ids || []).length === 1 ? "" : "s"}, found ${ago(f.created_at)}</p>
      <p class="msg">${esc(f.problem)}</p>
      <div class="qa-block"><span class="k">What will change</span><div class="reply">${esc(f.proposed_change)}</div></div>
      ${f.proposed_lesson ? `<div class="qa-block"><span class="k">Lesson the agent keeps</span><p class="small">${esc(f.proposed_lesson)}</p></div>` : ""}
      ${test(f.proposed_test)}
      <details class="qa-block"><summary class="small">Calls this is based on</summary>${evidence(f, true)}</details>
      <label class="sr-only" for="qa-why-${f.id}">Why?</label>
      <textarea id="qa-why-${f.id}" name="reason" required minlength="3" placeholder="Why approve or reject it? The agents learn from this." style="min-height:64px"></textarea>
      <div class="row" style="justify-content:flex-start;flex-wrap:wrap">
        <button class="btn small primary" type="submit" name="decision" value="approved">Approve</button>
        <button class="btn small" type="submit" name="decision" value="rejected">Reject</button>
      </div>
    </form>`;

  const doneCard = (f) => `<div class="req">
      <div class="row"><strong>${esc(biz(f.client_id))}: ${esc(f.title)}</strong><span class="chip ${QA_STATUS[f.status]?.[1] || ""}">${QA_STATUS[f.status]?.[0] || esc(f.status)}</span></div>
      ${f.jake_reason ? `<p class="small"><span class="muted">Why:</span> ${esc(f.jake_reason)}</p>` : ""}
      ${f.apply_log && ["failed", "applied"].includes(f.status) ? `<details><summary class="small muted">What happened</summary><p class="small" style="white-space:pre-line">${esc(f.apply_log)}</p></details>` : ""}
      ${f.status === "failed" ? `<div><button type="button" class="btn small" data-qa-retry="${f.id}">Try again</button></div>` : ""}
      ${f.status === "approved" ? `<div><button type="button" class="btn small" data-qa-retry="${f.id}">Apply now</button></div>` : ""}
      <p class="small muted">${ago(f.decided_at || f.created_at)}</p>
    </div>`;

  const pending = (fixes || []).filter((f) => f.status === "pending");
  const rest = (fixes || []).filter((f) => f.status !== "pending").slice(0, 25);
  const run = runs?.[0];
  return shell("qa", `
    <h1 style="margin-bottom:6px">Call QA</h1>
    <p class="lede">Every night each call is checked against the 9-point checklist. Repeated problems come here as fixes. Approved fixes are tested before they go live.</p>
    ${run ? `<p class="small muted" style="margin-bottom:12px">Last check ${ago(run.started_at).toLowerCase()}: ${run.calls_reviewed} call${run.calls_reviewed === 1 ? "" : "s"} reviewed, ${run.fixes_proposed} fix${run.fixes_proposed === 1 ? "" : "es"} found${run.error ? `, <span style="color:var(--nodetail)">with errors</span>` : ""}.</p>` : ""}
    <section class="section" style="margin-top:0">
      <div class="section-head"><h2>To review (${pending.length})</h2></div>
      <div class="card">${pending.map(pendingCard).join("") || '<div class="empty"><p>Nothing to review. The agents are behaving.</p></div>'}</div>
    </section>
    <section class="section">
      <div class="section-head"><h2>Decided</h2></div>
      <div class="card">${rest.map(doneCard).join("") || '<div class="empty"><p>Nothing yet.</p></div>'}</div>
    </section>`);
}

// Sends an approved fix to qa-apply. Safe to call more than once: qa-apply only takes fixes that are approved or failed.
async function qaApply(id) {
  try {
    const { data, error } = await sb.functions.invoke("qa-apply", { body: { fix_id: id } });
    if (error) throw error;
    toast(data?.status === "applied" ? "Fix tested and live." : data?.status === "failed" ? "The test didn't pass, so nothing changed. See What happened." : "Applying. Check back in a minute.", 5000);
  } catch {
    toast("Approved. It'll go live once auto-apply is switched on.", 5000);
  }
  route();
}

async function qaClick(t) {
  const d = t.dataset;
  if (d.qaTest) {
    if (!confirm("Mark this as a test call? It'll be hidden from the call lists and left out of the review.")) return true;
    const { data: n, error } = await sb.rpc("qa_mark_test_call", { p_call: d.qaTest });
    toast(error ? `Couldn't update: ${esc(error.message)}` : n ? "Marked as a test call. That fix had no real calls left, so it's been rejected." : "Marked as a test call.");
    if (!error) { state.callsFor = null; route(); }
    return true;
  }
  if (d.qaRetry) {
    t.disabled = true;
    if (t.textContent.includes("Try")) await sb.from("qa_fixes").update({ status: "approved" }).eq("id", d.qaRetry).eq("status", "failed");
    await qaApply(d.qaRetry);
    return true;
  }
  return false;
}

// =====================================================================
// Ads (foner admin only): which adverts bring sign-ups, trials and customers
// Data comes from foner.uk via assets/track.js → site_events / site_leads,
// spend is typed in here (ad_spend), and the ad_performance view does the maths.
// =====================================================================
const LEAD_STAGES = [
  ["new", "New sign-up", null],
  ["call_booked", "Call booked", "call_booked_at"],
  ["call_held", "Call held", "call_held_at"],
  ["trial", "On free month", "trial_started_at"],
  ["paying", "Paying", "paid_at"],
];
const LEAD_STAGE_CLS = { new: "st-new", call_booked: "st-visit_booked", call_held: "st-quoted", trial: "st-in_progress", paying: "st-won", lost: "st-lost" };
const ads = { leads: [], perf: [], spend: [] };

function leadStage(l) {
  if (l.lost_at) return "lost";
  for (let i = LEAD_STAGES.length - 1; i > 0; i--) if (l[LEAD_STAGES[i][2]]) return LEAD_STAGES[i][0];
  return "new";
}
const leadStageLabel = (s) => (s === "lost" ? "Lost" : LEAD_STAGES.find((x) => x[0] === s)[1]);
const leadChip = (s) => `<span class="chip ${LEAD_STAGE_CLS[s]}">${leadStageLabel(s)}</span>`;
const adLabel = (l) => (l.utm_content || l.utm_campaign ? esc(l.utm_content || l.utm_campaign) : l.has_fbclid ? "an untagged Facebook link" : "no ad");
const pl = (n, one, many = one + "s") => `${n} ${Number(n) === 1 ? one : many}`;
const money2 = (n) => (n == null ? "–" : new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(Number(n)));

async function loadAds() {
  const [l, p, s] = await Promise.all([
    sb.from("site_leads").select("*").order("created_at", { ascending: false }).limit(300),
    sb.from("ad_performance").select("*"),
    sb.from("ad_spend").select("*").order("week_start", { ascending: false }).limit(60),
  ]);
  const err = l.error || p.error || s.error;
  if (err) throw err;
  ads.leads = l.data; ads.perf = p.data; ads.spend = s.data;
}

async function viewAds() {
  if (!state.isAdmin) { location.hash = "#/"; return ""; }
  await loadAds();
  const sum = (k) => ads.perf.reduce((t, r) => t + Number(r[k] || 0), 0);
  const spend = sum("spend"), leads = sum("leads"), trials = sum("trials"), paying = sum("paying"), visitors = sum("visitors");
  const per = (n) => (n ? money2(spend / n) : "–");

  const perfCard = (r) => {
    const cpc = r.cost_per_customer != null ? Number(r.cost_per_customer) : null;
    const avgMrr = r.paying ? Number(r.monthly_revenue) / r.paying : null;
    const payback = cpc != null && avgMrr ? cpc / avgMrr : null;
    return `<div class="setting">
      <div class="row"><strong>${r.campaign === "(no campaign)" ? "Not from a tagged ad" : esc(r.ad)}</strong><span class="muted small">${r.campaign === "(no campaign)" ? "organic, direct or untagged" : esc(r.campaign)}</span></div>
      <p class="small">${pl(r.visitors, "visitor")} → <strong>${pl(r.leads, "sign-up")}</strong> → ${pl(r.calls_booked, "call")} → ${pl(r.trials, "trial")} → <strong>${r.paying}</strong> paying</p>
      ${Number(r.spend) > 0 ? `<p class="small muted">Spent ${money2(r.spend)}. Per sign-up ${money2(r.cost_per_lead)}, per trial ${money2(r.cost_per_trial)}, per customer ${money2(r.cost_per_customer)}${payback != null ? `. Pays back in ${payback < 1 ? "under a month" : `${payback.toFixed(1)} months`}` : ""}.</p>`
        : r.campaign === "(no campaign)" ? "" : '<p class="small muted">No spend added for this ad yet.</p>'}
    </div>`;
  };
  const perf = [...ads.perf].sort((a, b) => Number(b.spend) - Number(a.spend) || b.leads - a.leads || b.visitors - a.visitors);

  const leadRow = (l) => `<button class="setting lead-row" data-lead="${l.id}">
      <div class="row"><strong>${esc(l.name)}</strong>${leadChip(leadStage(l))}</div>
      <span class="small">${esc(l.email)}${l.website ? `, ${esc(l.website)}` : ""}</span>
      <span class="small muted">${ago(l.created_at)} from ${adLabel(l)}${l.monthly_value ? `, ${money2(l.monthly_value)} a month` : ""}</span>
    </button>`;

  const spendRow = (s) => `<div class="setting"><div class="row">
      <span><strong>${money2(s.spend)}</strong> <span class="small">${esc(s.utm_content)}</span><br><span class="small muted">Week of ${dayFmt.format(new Date(s.week_start + "T12:00:00Z"))}, ${esc(s.utm_campaign)}</span></span>
      <button class="link danger small" data-del-spend="${s.id}" aria-label="Delete this spend entry">Delete</button></div></div>`;

  return shell("ads", `
    <h1 style="margin-bottom:6px">Ads</h1>
    <p class="lede">Which adverts bring sign-ups, free months and paying customers.</p>
    <div class="card panel-pad"><div class="figs ads-figs">
      <div><div class="num">${money2(spend)}</div><div class="lbl">spent on ads</div></div>
      <div><div class="num">${leads}</div><div class="lbl">sign-ups (${visitors} visitors)</div></div>
      <div><div class="num">${per(leads)}</div><div class="lbl">per sign-up</div></div>
      <div><div class="num">${per(trials)}</div><div class="lbl">per free month started</div></div>
      <div><div class="num">${paying}</div><div class="lbl">paying customers</div></div>
      <div><div class="num">${per(paying)}</div><div class="lbl">per paying customer</div></div>
    </div></div>

    <section class="section">
      <div class="section-head"><h2>Each ad</h2></div>
      <div class="card">${perf.map(perfCard).join("") || '<div class="empty"><p>No ad traffic yet. Once an ad with the tracking tags runs, each ad shows here.</p></div>'}</div>
      <p class="muted small" style="margin-top:8px">Give an ad at least 2 to 3 times your target cost per sign-up before judging it. Trials only become customers after the free month, so check back then.</p>
    </section>

    <section class="section">
      <div class="section-head"><h2>Sign-ups (${ads.leads.length})</h2></div>
      <div class="card">${ads.leads.map(leadRow).join("") || '<div class="empty"><p>No sign-ups yet.</p></div>'}</div>
      ${ads.leads.length ? '<p class="muted small" style="margin-top:8px">Tap a sign-up to move it on as you call them, start their free month or they start paying.</p>' : ""}
    </section>

    <section class="section">
      <div class="section-head"><h2>Ad spend</h2><button class="btn small primary" data-add-spend>${I.plus}Add spend</button></div>
      <div class="card">${ads.spend.map(spendRow).join("") || '<div class="empty"><p>Add what each ad spent each week, from Meta Ads Manager.</p></div>'}</div>
    </section>`);
}

function leadSheet(l) {
  const cur = leadStage(l);
  const stageOpts = [...LEAD_STAGES.map(([k, label]) => [k, label]), ["lost", "Lost"]];
  openSheet({
    title: esc(l.name),
    intro: `${esc(l.email)}${l.website ? `, ${esc(l.website)}` : ""}<br>Signed up ${ago(l.created_at).toLowerCase()} from ${adLabel(l)}${l.utm_campaign && l.utm_content ? ` (${esc(l.utm_campaign)})` : ""}`,
    body: `${fld("Where they're up to", `<select class="input" name="stage">${stageOpts.map(([k, label]) => opt(k, label, k === cur)).join("")}</select>`)}
      ${fld("Monthly value (£)", `<input class="input" type="number" inputmode="decimal" min="0" step="0.01" name="mv" value="${l.monthly_value ?? ""}" placeholder="49">`, "when they pay")}
      ${fld("Notes", `<textarea name="notes" maxlength="2000" style="min-height:72px">${esc(l.notes || "")}</textarea>`)}
      <p class="small"><a href="mailto:${esc(l.email)}">Email ${esc(firstName(l.name)) || "them"}</a></p>`,
    submit: "Save",
    onSubmit: async (fd) => {
      const stage = String(fd.get("stage"));
      const now = new Date().toISOString();
      const patch = { notes: String(fd.get("notes") || "").trim() || null };
      const mv = String(fd.get("mv") || "").trim();
      patch.monthly_value = mv === "" ? null : Number(mv);
      if (stage === "lost") patch.lost_at = l.lost_at || now;
      else {
        patch.lost_at = null;
        const idx = LEAD_STAGES.findIndex((x) => x[0] === stage);
        LEAD_STAGES.forEach(([, , col], i) => { if (col) patch[col] = i <= idx ? l[col] || now : null; });
        if (stage === "paying" && patch.monthly_value == null) patch.monthly_value = 49;
      }
      const { error } = await sb.from("site_leads").update(patch).eq("id", l.id);
      if (error) { toast(`Couldn't save: ${esc(error.message)}`); return false; }
      toast(`${esc(firstName(l.name)) || "Lead"} moved to ${leadStageLabel(stage).toLowerCase()}.`);
      route();
      return true;
    },
  });
}

function spendSheet() {
  const known = ads.perf.filter((r) => r.campaign !== "(no campaign)");
  const last = ads.spend[0];
  const camps = [...new Set(known.map((r) => r.campaign))];
  const adNames = [...new Set(known.map((r) => r.ad).filter((a) => a !== "(no ad)"))];
  openSheet({
    title: "Add ad spend",
    intro: "From Meta Ads Manager: what one ad spent in one week. Adding the same ad and week again replaces it.",
    body: `${fld("Week starting", `<input class="input" type="date" name="week" required value="${mondayOf(todayKey())}">`)}
      ${fld("Campaign name", `<input class="input" name="campaign" required list="dl-camps" autocomplete="off" value="${esc(last?.utm_campaign || camps[0] || "")}">`)}
      ${fld("Ad name", `<input class="input" name="ad" required list="dl-ads" autocomplete="off" placeholder="e.g. missed-calls-stat-v1">`, "exactly as named in Meta")}
      ${fld("Spent (£)", `<input class="input" type="number" inputmode="decimal" min="0" step="0.01" name="spend" required>`)}
      <datalist id="dl-camps">${camps.map((c) => `<option value="${esc(c)}">`).join("")}</datalist>
      <datalist id="dl-ads">${adNames.map((c) => `<option value="${esc(c)}">`).join("")}</datalist>`,
    submit: "Save spend",
    onSubmit: async (fd) => {
      const row = {
        week_start: String(fd.get("week")),
        utm_campaign: String(fd.get("campaign")).trim(),
        utm_content: String(fd.get("ad")).trim(),
        spend: Number(fd.get("spend")),
      };
      if (!row.week_start || !row.utm_campaign || !row.utm_content || !(row.spend >= 0)) { toast("Fill in every box."); return false; }
      const { error } = await sb.from("ad_spend").upsert(row, { onConflict: "week_start,utm_campaign,utm_content" });
      if (error) { toast(`Couldn't save: ${esc(error.message)}`); return false; }
      toast("Spend saved.");
      route();
      return true;
    },
  });
}

async function adsClick(t) {
  const d = t.dataset;
  if (d.lead) { const l = ads.leads.find((x) => x.id === d.lead); if (l) leadSheet(l); return true; }
  if (d.addSpend !== undefined) { spendSheet(); return true; }
  if (d.delSpend) {
    if (!confirm("Delete this spend entry?")) return true;
    const { error } = await sb.from("ad_spend").delete().eq("id", d.delSpend);
    toast(error ? `Couldn't delete: ${esc(error.message)}` : "Spend deleted.");
    if (!error) route();
    return true;
  }
  return false;
}

function viewLogin(msg = "") {
  return `<div class="login"><div class="login-inner">
    <img src="icons/logo-dark.png" alt="foner" width="155" height="40">
    <div><h1>Your calls, in one place</h1><p style="margin-top:8px">Sign in to see who called, ring them back and adjust your receptionist.</p></div>
    <form id="login-form" novalidate>
      <label>Email<input class="input" type="email" name="email" autocomplete="email" inputmode="email" required></label>
      <label>Password<input class="input" type="password" name="password" autocomplete="current-password" required></label>
      ${msg ? `<p class="err" role="alert">${esc(msg)}</p>` : ""}
      <button class="btn primary" type="submit">Sign in</button>
    </form>
    <p class="small">Forgotten your password, or don't have one yet? Email <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.</p>
  </div></div>`;
}

function viewSetPassword() {
  return `<div class="login"><div class="login-inner">
    <img src="icons/logo-dark.png" alt="foner" width="155" height="40">
    <div><h1>Choose a password</h1><p style="margin-top:8px">You'll use this with your email to sign in.</p></div>
    <form id="setpw-form">
      <label>New password<input class="input" type="password" name="pw" minlength="8" autocomplete="new-password" required></label>
      <button class="btn primary" type="submit">Save password</button>
    </form>
  </div></div>`;
}

function viewNoSignal() {
  return `<div class="login"><div class="login-inner">
    <img src="icons/logo-dark.png" alt="foner" width="155" height="40">
    <div role="status"><h1>Can't reach foner</h1><p style="margin-top:8px">Check your signal or wifi. We'll keep trying, and your calls will appear as soon as you're back online.</p></div>
    <button class="btn primary" data-retry="1">Try again</button>
  </div></div>`;
}

function viewNoBusiness() {
  return `<div class="login"><div class="login-inner">
    <img src="icons/logo-dark.png" alt="foner" width="155" height="40">
    <div><h1>Almost there</h1><p style="margin-top:8px">You're signed in as ${esc(state.email)}, but this email isn't linked to a business yet. Email <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> and we'll connect it.</p></div>
    <button class="btn" id="signout">Sign out</button>
  </div></div>`;
}

// ---------- sheet ----------
function openSheet({ title, intro = "", body, submit, onSubmit }) {
  const wrap = document.createElement("div");
  wrap.className = "scrim";
  wrap.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-t">
    <div class="grab" aria-hidden="true"></div>
    <h2 id="sheet-t">${title}</h2>
    ${intro ? `<p class="muted small" style="margin-top:6px">${intro}</p>` : ""}
    <form class="stack" style="margin-top:14px">${body}
      <div class="foot"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary">${submit}</button></div>
    </form></div>`;
  const prevFocus = document.activeElement;
  const close = () => { wrap.remove(); prevFocus?.focus?.(); };
  wrap.addEventListener("click", (e) => { if (e.target === wrap || e.target.closest("[data-close]")) close(); });
  wrap.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  wrap.querySelector("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.submitter || wrap.querySelector('[type="submit"]');
    btn.disabled = true;
    const ok = await onSubmit(new FormData(e.target));
    btn.disabled = false;
    if (ok !== false) close();
  });
  document.body.appendChild(wrap);
  wrap.querySelector("textarea, input")?.focus();
}

async function sendRequest({ kind, section = null, message, call_id = null }) {
  const { data, error } = await sb.from("change_requests")
    .insert({ client_id: state.clientId, kind, section, message, call_id })
    .select().single();
  if (error) { toast("Couldn't send that. Check your connection and try again."); return false; }
  state.requests.unshift(data);
  toast("Sent to foner. Progress shows under Your requests on the Receptionist page.");
  return true;
}

// =====================================================================
// CRM: jobs, customers, calendar, money
// =====================================================================
const fld = (label, control, hint = "") =>
  `<label class="field">${label}${hint ? ` <span class="hint">${hint}</span>` : ""}${control}</label>`;
const opt = (v, l, sel) => `<option value="${esc(v)}" ${sel ? "selected" : ""}>${esc(l)}</option>`;
const normPhone = (p) => {
  let d = String(p || "").replace(/\D/g, "");
  if (d.startsWith("44") && d.length === 12) d = "0" + d.slice(2);
  return d;
};
function swapList(id, html) { const el = document.getElementById(id); if (el) el.innerHTML = html; }
const stageChip = (s) => `<span class="chip st-${s}">${STAGES[s]}</span>`;
const mapLink = (a) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a)}`;

function nextSteps(job, compact = false) {
  const b = (step, label, primary) =>
    `<button class="btn ${primary ? "primary" : ""} ${compact ? "small" : ""}" data-step="${step}" data-job="${job.id}">${label}</button>`;
  switch (job.stage) {
    case "new": return b("visit", "Book quote visit", false);
    case "visit_booked": return "";
    case "quoted": return b("won", "Won at a different price", false);
    case "won": return b("book", "Book the job", true);
    case "booked": return b("complete", "Mark completed", true);
    default: return "";
  }
}

function jobLine(j) {
  const ev = nextEventFor(j.id);
  if (ev) return `${EVENT_KIND[ev.kind]} ${prettyDay(eventDays(ev)[0])}${ev.all_day ? "" : ` ${eventTime(ev)}`}`;
  if (j.stage === "quoted" && j.quoted_at) return `Quoted ${prettyDay(j.quoted_at).toLowerCase()}`;
  if (j.stage === "completed" && j.completed_at) return `Completed ${prettyDay(j.completed_at).toLowerCase()}`;
  if (j.stage === "lost") return j.lost_reason || "Lost";
  return `Added ${ago(j.created_at).toLowerCase()}`;
}

function jobCard(j) {
  const cu = customerById(j.customer_id);
  const val = j.won_amount ?? j.quote_amount;
  return `<a class="card jobcard" href="#/jobs/${j.id}">
    <span class="jc-main">
      <span class="name">${esc(custName(cu))}</span>
      <span class="what">${esc(cap(j.service) || "Job")}${j.address || cu?.address ? `, ${esc(shortAddress(j.address || cu?.address))}` : ""}</span>
      <span class="sub">${esc(jobLine(j))}${j.from_foner ? '<span class="via">via foner</span>' : ""}</span>
    </span>
    <span class="jc-side">${stageChip(j.stage)}${val != null ? `<span class="amt">${gbp(val)}</span>` : ""}</span>
  </a>`;
}

function eventCard(e, { showDay = false } = {}) {
  const cu = customerById(e.customer_id);
  const job = jobById(e.job_id);
  const phone = cu?.phone;
  const who = cu ? custName(cu) : e.title || EVENT_KIND[e.kind];
  const sub = [e.title && cu ? e.title : job?.service ? cap(job.service) : "", e.address || ""].filter(Boolean).join(", ");
  return `<article class="card evcard ev-${e.kind} ${e.done ? "is-done" : ""}">
    <div class="ev-time"><span>${showDay ? prettyDay(eventDays(e)[0]) : eventTime(e)}</span></div>
    <div class="ev-body">
      <button class="ev-open" data-ev-edit="${e.id}">
        <span class="chip ek-${e.kind}">${EVENT_KIND[e.kind]}</span>
        <span class="name">${esc(who)}</span>
        ${sub ? `<span class="what">${esc(sub)}</span>` : ""}
      </button>
      ${workerLine(e)}
      <div class="ev-acts">
        ${phone ? `<a class="btn small" href="tel:${digits(phone)}">${I.phone}Call</a>` : ""}
        ${e.address ? `<a class="btn small" href="${mapLink(e.address)}" target="_blank" rel="noopener">${I.map}Directions</a>` : ""}
        ${job ? `<a class="btn small ghost" href="#/jobs/${job.id}">Job</a>` : ""}
        <button class="btn small ${e.done ? "done" : ""}" data-ev-done="${e.id}" aria-pressed="${e.done}">${I.check}${e.done ? "Done" : "Mark done"}</button>
      </div>
    </div>
  </article>`;
}

function jobPanelForCall(c) {
  if (c.kind === "silent") return "";
  const job = jobById(c.job_id);
  const cu = customerById(c.customer_id);
  if (job) {
    const val = job.won_amount ?? job.quote_amount;
    return `<section class="section"><div class="card panel-pad jobpanel">
      <div class="row"><div><p class="muted small">Job</p><p class="jp-title"><a href="#/jobs/${job.id}">${esc(cap(job.service) || "Job")}</a></p></div>
        <div style="text-align:right">${stageChip(job.stage)}${val != null ? `<p class="amt">${gbp(val)}</p>` : ""}</div></div>
      ${priceStrip(job)}
      <p class="small" style="color:var(--ink-2)">${esc(jobLine(job))}</p>
      <div class="jp-acts">${nextSteps(job, true)}<a class="btn small ghost" href="#/jobs/${job.id}">Open job</a></div>
    </div></section>`;
  }
  if (cu) {
    return `<section class="section"><div class="card panel-pad jobpanel">
      <p class="small" style="color:var(--ink-2)">${esc(custName(cu))} is already a customer${state.jobs.some((j) => j.customer_id === cu.id) ? " with earlier jobs" : ""}.</p>
      <div class="jp-acts"><button class="btn small primary" data-newjob-cust="${cu.id}" data-from-call="${c.id}">${I.plus}Start a job</button><a class="btn small ghost" href="#/customers/${cu.id}">Open customer</a></div>
    </div></section>`;
  }
  return `<section class="section"><div class="card panel-pad jobpanel">
    <p class="small" style="color:var(--ink-2)">Not linked to a customer yet.</p>
    <div class="jp-acts"><button class="btn small primary" data-new-job="1" data-from-call="${c.id}">${I.plus}Add as customer and job</button></div>
  </div></section>`;
}

// ---------- Jobs ----------
const JOB_FILTERS = [
  ["active", "Active", (j) => OPEN_STAGES.includes(j.stage)],
  ["new", "New", (j) => j.stage === "new"],
  ["visit_booked", "Visit booked", (j) => j.stage === "visit_booked"],
  ["quoted", "Quoted", (j) => j.stage === "quoted"],
  ["won", "Won and booked", (j) => j.stage === "won" || j.stage === "booked"],
  ["completed", "Completed", (j) => j.stage === "completed"],
  ["lost", "Lost", (j) => j.stage === "lost"],
  ["all", "All", () => true],
];
function jobsListInner() {
  const test = (JOB_FILTERS.find((f) => f[0] === state.jobFilter) || JOB_FILTERS[0])[2];
  const q = state.jobQuery.trim().toLowerCase();
  const list = state.jobs.filter(test).filter((j) => {
    if (!q) return true;
    const cu = customerById(j.customer_id);
    return [cu?.name, cu?.phone, j.address, cu?.address, j.service, j.notes].some((v) => String(v || "").toLowerCase().includes(q));
  });
  if (!list.length) {
    return state.jobs.length
      ? `<div class="card empty"><h3>No jobs here</h3><p>Try another filter or search.</p></div>`
      : `<div class="card empty"><h3>No jobs yet</h3><p>Every enquiry call becomes a job automatically. You can also add leads from WhatsApp, Facebook or your website.</p><p style="margin-top:12px"><button class="btn primary" data-new-job="1">${I.plus}Add a job</button></p></div>`;
  }
  return list.map(jobCard).join("");
}
function viewJobs() {
  const counts = Object.fromEntries(JOB_FILTERS.map(([k, , t]) => [k, state.jobs.filter(t).length]));
  const quotedOpen = state.jobs.filter((j) => j.stage === "quoted").reduce((s, j) => s + Number(j.quote_amount || 0), 0);
  return shell("jobs", `
    ${custSwitch("jobs", `<button class="btn primary small" data-new-job="1" aria-label="Add a job">${I.plus}<span class="add-l">Add</span></button>`)}<h1 class="sr-only">Jobs</h1>
    ${quotedOpen ? `<p class="lede">${gbp(quotedOpen)} of quotes waiting for an answer.</p>` : ""}
    <label class="sr-only" for="jq">Search jobs</label>
    <input id="jq" class="search" type="search" placeholder="Search name, address or job" value="${esc(state.jobQuery)}" autocomplete="off">
    <div class="filters" role="group" aria-label="Show">${JOB_FILTERS.map(([k, l]) => `<button data-jfilter="${k}" aria-pressed="${state.jobFilter === k}">${l}${k !== "all" ? ` (${counts[k]})` : ""}</button>`).join("")}</div>
    <div class="list" id="job-list">${jobsListInner()}</div>`);
}

async function viewJob(id) {
  let job = jobById(id);
  if (!job) {
    const { data, error } = await sb.from("jobs").select("*").eq("id", id).maybeSingle();
    if (error) throw error; // no connection isn't the same as a deleted job
    if (data && data.client_id !== state.clientId && state.clients.some((x) => x.id === data.client_id)) {
      state.clientId = data.client_id; store.set("foner.client", data.client_id);
      state.callsFor = null; await Promise.all([loadCalls(true), loadCRM(true)]); subscribe();
    }
    job = jobById(id);
  }
  if (!job) return shell("jobs", `<a class="back" href="#/jobs">${I.back}Jobs</a><div class="card empty"><h3>Job not found</h3><p>It may have been deleted.</p></div>`);
  const cu = customerById(job.customer_id);
  const phone = cu?.phone;
  const wa = waLink(phone);
  const addr = job.address || cu?.address;
  const evs = state.events.filter((e) => e.job_id === job.id).sort((a, b) => b.starts_at.localeCompare(a.starts_at));
  const calls = state.calls.filter((c) => live(c) && c.job_id === job.id);
  const lost = job.stage === "lost";
  const curIdx = STAGE_ORDER.indexOf(job.stage);
  const steps = STAGE_ORDER.map((s, i) => {
    const cls = lost ? "" : i < curIdx ? "done" : i === curIdx ? "current" : "";
    return `<li class="${cls}"><span class="pip" aria-hidden="true"></span><span>${STAGES[s]}</span></li>`;
  }).join("");
  const facts = [
    ["Quote", job.quote_amount != null && gbp(job.quote_amount)],
    ["Quote sent", job.quoted_at && prettyDay(job.quoted_at, true)],
    ["Accepted at", job.won_amount != null && gbp(job.won_amount)],
    ["Won on", job.won_at && prettyDay(job.won_at, true)],
    ["Job date", job.job_date && prettyDay(job.job_date, true)],
    ["Completed", job.completed_at && prettyDay(job.completed_at, true)],
    ["Lost", job.lost_reason && esc(job.lost_reason)],
    ["Came from", cu && esc(SOURCES[cu.source] || cu.source)],
    ["Notes", job.notes && esc(job.notes)],
  ].filter(([, v]) => v);
  const steps_ = nextSteps(job);
  if (invoicing()) await loadDocs(); // the customer may have accepted or paid since the last look
  return shell("jobs", `
    <div class="back-row"><a class="back" href="#/jobs">${I.back}Jobs</a><button class="btn ghost small" data-edit-job="${job.id}">Edit</button></div>
    <div class="detail-head">
      <div>${stageChip(job.stage)}${job.from_foner ? ' <span class="via">via foner</span>' : ""}</div>
      <h1><a class="plain" href="#/customers/${cu?.id || ""}">${esc(custName(cu))}</a></h1>
      <p class="title">${esc(cap(job.service) || "Job")}</p>
      ${addr ? `<p class="when">${esc(addr)}</p>` : ""}
    </div>
    <div class="actions">
      ${phone ? `<a class="btn primary" href="tel:${digits(phone)}">${I.phone}Call ${esc(firstName(cu?.name) || prettyNumber(phone))}</a>` : ""}
      ${wa ? `<a class="btn whatsapp" href="${wa}" target="_blank" rel="noopener">${I.wa}WhatsApp</a>` : ""}
      ${addr ? `<a class="btn" href="${mapLink(addr)}" target="_blank" rel="noopener">${I.map}Directions</a>` : ""}
    </div>
    <section class="section"><div class="card panel-pad nextstep">
      <h2>Price</h2>${priceStrip(job)}
      ${steps_ ? `<div class="ns-acts" style="margin-top:10px">${steps_}</div>` : ""}
    </div></section>
    ${docPanel(job)}
    <section class="section"><ol class="stepper ${lost ? "is-lost" : ""}" aria-label="Progress">${steps}</ol>
      ${lost ? `<p class="lostline">Lost${job.lost_reason ? `: ${esc(job.lost_reason)}` : ""}</p>` : ""}</section>
    ${facts.length ? `<section class="section"><div class="section-head"><h2>Details</h2></div><dl class="card facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl></section>` : ""}
    <section class="section">
      <div class="section-head"><h2>Bookings</h2><button class="btn ghost small" data-new-event="1" data-job="${job.id}">${I.plus}Add booking</button></div>
      <div class="list">${evs.map((e) => eventCard(e, { showDay: true })).join("") || '<div class="card empty"><p>No visits, jobs or call-backs booked yet.</p></div>'}</div>
    </section>
    ${calls.length ? `<section class="section"><div class="section-head"><h2>Calls</h2></div><div class="list">${calls.map((c) => callRow(c)).join("")}</div></section>` : ""}
    <section class="section">
      <div class="card panel-pad stack">
        <label class="field" for="stage-sel">Change stage <span class="hint">For corrections. The buttons above fill in dates for you.</span></label>
        <select id="stage-sel" class="input" data-job="${job.id}">${Object.entries(STAGES).map(([k, l]) => opt(k, l, k === job.stage)).join("")}</select>
      </div>
    </section>
    <p style="margin-top:20px" class="small"><button class="link danger" data-del-job="${job.id}">Delete this job</button></p>`);
}

// ---------- Customers ----------
function customersListInner() {
  const q = state.custQuery.trim().toLowerCase();
  const list = state.customers.filter((c) =>
    !q || [c.name, c.phone, c.email, c.address].some((v) => String(v || "").toLowerCase().includes(q)));
  if (!list.length) return `<div class="card empty"><h3>${state.customers.length ? "No customers match" : "No customers yet"}</h3><p>${state.customers.length ? "Try a different search." : "Callers are added automatically. You can add others yourself."}</p></div>`;
  return list.map((c) => {
    const jobs = state.jobs.filter((j) => j.customer_id === c.id);
    const won = jobs.filter((j) => ["won", "booked", "completed"].includes(j.stage)).reduce((s, j) => s + jobValue(j), 0);
    return `<a class="card jobcard" href="#/customers/${c.id}">
      <span class="jc-main"><span class="name">${esc(custName(c))}</span>
        ${c.address ? `<span class="what">${esc(shortAddress(c.address))}</span>` : ""}
        <span class="sub">${jobs.length} ${jobs.length === 1 ? "job" : "jobs"}${c.phone ? `, ${esc(prettyNumber(c.phone))}` : ""}</span></span>
      <span class="jc-side"><span class="chip src">${esc(SOURCES[c.source] || c.source)}</span>${won ? `<span class="amt">${gbp(won)}</span>` : ""}</span>
    </a>`;
  }).join("");
}
function viewCustomers() {
  return shell("customers", `
    ${custSwitch("customers", `<button class="btn primary small" data-new-job="1" data-customer-only="1" aria-label="Add a customer">${I.plus}<span class="add-l">Add</span></button>`)}<h1 class="sr-only">Customers</h1>
    <label class="sr-only" for="cq">Search customers</label>
    <input id="cq" class="search" type="search" placeholder="Search name, number or address" value="${esc(state.custQuery)}" autocomplete="off">
    <div class="list" id="cust-list">${customersListInner()}</div>`);
}
async function viewCustomer(id) {
  const cu = customerById(id);
  if (!cu) return shell("customers", `<a class="back" href="#/customers">${I.back}Customers</a><div class="card empty"><h3>Customer not found</h3></div>`);
  const jobs = state.jobs.filter((j) => j.customer_id === id);
  const calls = state.calls.filter((c) => live(c) && c.customer_id === id);
  const wa = waLink(cu.phone);
  const facts = [
    ["Number", cu.phone && `<a href="tel:${digits(cu.phone)}">${esc(prettyNumber(cu.phone))}</a>`],
    ["Email", cu.email && `<a href="mailto:${esc(cu.email)}">${esc(cu.email)}</a>`],
    ["Address", cu.address && `${esc(cu.address)} <a class="small" href="${mapLink(cu.address)}" target="_blank" rel="noopener">Map</a>`],
    ["Came from", esc(SOURCES[cu.source] || cu.source)],
    ["Customer since", prettyDay(dayKey(new Date(cu.created_at)), true)],
    ["Notes", cu.notes && esc(cu.notes)],
  ].filter(([, v]) => v);
  return shell("customers", `
    <div class="back-row"><a class="back" href="#/customers">${I.back}Customers</a><button class="btn ghost small" data-edit-cust="${cu.id}">Edit</button></div>
    <div class="detail-head"><h1>${esc(custName(cu))}</h1></div>
    <div class="actions">
      ${cu.phone ? `<a class="btn primary" href="tel:${digits(cu.phone)}">${I.phone}Call</a>` : ""}
      ${wa ? `<a class="btn whatsapp" href="${wa}" target="_blank" rel="noopener">${I.wa}WhatsApp</a>` : ""}
      ${cu.email ? `<a class="btn" href="mailto:${esc(cu.email)}">${I.mail}Email</a>` : ""}
    </div>
    <section class="section"><dl class="card facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl></section>
    ${(() => {
      const open = jobs.filter((j) => OPEN_STAGES.includes(j.stage) || j.stage === "won");
      if (!open.length) return `<section class="section"><div class="card panel-pad nextstep"><h2>Price</h2>
        <button class="btn primary price-add" data-price-cust="${cu.id}"><span class="pound-ico" aria-hidden="true">£</span>Add price</button></div></section>`;
      return open.map((j) => `<section class="section"><div class="card panel-pad nextstep">
        <h2>${esc(cap(j.service) || "Price")}</h2>${priceStrip(j)}</div></section>`).join("");
    })()}
    <section class="section">
      <div class="section-head"><h2>Jobs</h2><button class="btn ghost small" data-newjob-cust="${cu.id}">${I.plus}New job</button></div>
      <div class="list">${jobs.map(jobCard).join("") || '<div class="card empty"><p>No jobs yet.</p></div>'}</div>
    </section>
    ${calls.length ? `<section class="section"><div class="section-head"><h2>Calls</h2></div><div class="list">${calls.map((c) => callRow(c)).join("")}</div></section>` : ""}
    <p style="margin-top:20px" class="small"><button class="link danger" data-del-cust="${cu.id}">Delete this customer</button> <span class="muted">(also deletes their jobs and bookings)</span></p>`);
}

// ---------- Calendar ----------
function calendarFeed() {
  const tok = client()?.calendar_token;
  if (!tok) return null;
  const https = `${SUPABASE_URL}/functions/v1/calendar?token=${tok}`;
  return { https, webcal: https.replace(/^https:/, "webcal:") };
}
// The week across the top of the diary, shared by the owner's calendar and a worker's diary
const weekStrip = (days, byDay) => days.map((k) => {
  const n = (byDay[k] || []).filter((e) => !e.done).length;
  const d = new Date(`${k}T12:00:00Z`);
  return `<a class="wday ${k === todayKey() ? "today" : ""}" href="#d-${k}" data-scroll="d-${k}">
      <span class="wd">${new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "narrow" }).format(d)}</span>
      <span class="wn">${d.getUTCDate()}</span><span class="wdot ${n ? "on" : ""}" aria-hidden="true"></span></a>`;
}).join("");
const weekBar = (strip) => `<div class="weekbar">
      <button class="btn icon small" data-cal="-7" aria-label="Previous week">${I.back}</button>
      <div class="wstrip">${strip}</div>
      <button class="btn icon small" data-cal="7" aria-label="Next week">${I.next}</button>
    </div>
    ${state.calStart !== mondayOf(todayKey()) ? `<p style="margin:-4px 0 10px"><button class="link" data-cal="today">Back to this week</button></p>` : ""}`;
function viewCalendar() {
  const tk = todayKey();
  if (!state.calStart) state.calStart = mondayOf(tk);
  const feed = calendarFeed();
  const byDay = {};
  for (const e of state.events.filter(whoShown)) for (const d of eventDays(e)) (byDay[d] ||= []).push(e);
  const sortDay = (a, b) => (a.all_day === b.all_day ? a.starts_at.localeCompare(b.starts_at) : a.all_day ? -1 : 1);

  const feedCard = feed ? `<section class="section"><div class="card panel-pad stack">
      <h2>See bookings in your phone's calendar</h2>
      <p class="small" style="color:var(--ink-2)">Subscribe once and every visit, job and call-back you add here appears in your iPhone or Google calendar, updating automatically. Make changes here in foner.</p>
      <div class="jp-acts"><a class="btn primary small" href="${feed.webcal}">${I.calendar}Add to iPhone Calendar</a><button class="btn small" data-copy-cal="${esc(feed.https)}">${I.copy}Copy link for Google</button></div>
      <p class="muted small">Keep this link private: anyone with it can see your bookings.</p>
    </div></section>` : "";

  if (desktop.matches) {
    // Month grid
    const first = `${state.calStart.slice(0, 7)}-01`;
    const gridStart = mondayOf(first);
    const monthName = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(`${first}T12:00:00Z`));
    let cells = "";
    for (let i = 0; i < 42; i++) {
      const k = addDays(gridStart, i);
      const evs = (byDay[k] || []).sort(sortDay);
      const out = k.slice(0, 7) !== first.slice(0, 7);
      cells += `<div class="mcell ${out ? "out" : ""} ${k === tk ? "today" : ""}">
        <button class="mday" data-new-event="1" data-day="${k}" aria-label="Add booking on ${prettyDay(k, true)}">${Number(k.slice(8))}</button>${wxSlot(k, true)}
        ${evs.slice(0, 3).map((e) => `<button class="mev ek-${e.kind} ${e.done ? "is-done" : ""}" data-ev-edit="${e.id}">${e.all_day ? "" : `<b>${eventTime(e)}</b> `}${workerById(e.worker_id) ? `${esc(firstName(workerById(e.worker_id).name))}: ` : ""}${esc(custName(customerById(e.customer_id)) !== "Unnamed customer" ? custName(customerById(e.customer_id)) : e.title || EVENT_KIND[e.kind])}</button>`).join("")}
        ${evs.length > 3 ? `<span class="more">+${evs.length - 3} more</span>` : ""}
      </div>`;
    }
    return shell("calendar", `
      <div class="page-head"><h1>${monthName}</h1>
        <div class="cal-nav"><button class="btn small" data-cal="-month" aria-label="Previous month">${I.back}</button><button class="btn small" data-cal="today">Today</button><button class="btn small" data-cal="+month" aria-label="Next month">${I.next}</button><button class="btn primary small" data-new-event="1">${I.plus}Add</button></div></div>
      ${whoFilter()}
      <section id="wx-card" aria-labelledby="wx-h"></section>
      <div class="legend"><span class="chip ek-quote_visit">Quote visit</span><span class="chip ek-job">Job</span><span class="chip ek-callback">Call back</span></div>
      <div class="mgrid">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => `<div class="mhead">${d}</div>`).join("")}${cells}</div>
      ${feedCard}`);
  }

  // Phone: a week at a time
  const days = Array.from({ length: 7 }, (_, i) => addDays(state.calStart, i));
  const monthName = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(`${days[3]}T12:00:00Z`));
  const strip = weekStrip(days, byDay);
  const agenda = days.map((k) => {
    const evs = (byDay[k] || []).sort(sortDay);
    return `<div class="aday" id="d-${k}">
      <div class="aday-head"><h3>${prettyDay(k)}</h3>${wxSlot(k)}<button class="btn ghost small" data-new-event="1" data-day="${k}" aria-label="Add booking on ${prettyDay(k, true)}">${I.plus}</button></div>
      ${evs.length ? `<div class="list">${evs.map((e) => eventCard(e)).join("")}</div>` : `<p class="free">Nothing booked</p>`}
    </div>`;
  }).join("");
  return shell("calendar", `
    <div class="page-head"><h1>${monthName}</h1><button class="btn primary small" data-new-event="1">${I.plus}Add</button></div>
    ${whoFilter()}
    ${weekBar(strip)}
    <p class="muted small" id="wx-note"></p>
    <div class="agenda">${agenda}</div>
    ${feedCard}`);
}

// ---------- weather ----------
// The place and its forecast stay on this device. The `weather` function fetches the forecast and stores nothing.
const WX_ICON = (() => {
  const svg = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
  const cloud = '<path d="M7 16a4 4 0 0 1-.4-8A5.5 5.5 0 0 1 17 9.200a3.4 3.4 0 0 1 0 6.800z"/>';
  return {
    sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.600l1.4 1.400M17 17l1.4 1.400M5.6 18.4 7 17M17 7l1.4-1.4"/>'),
    part: svg('<path d="M8 3v1.500M3 8h1.500M4.5 4.500l1 1M12.5 4.500l-1 1M5.2 10.500A3.4 3.4 0 0 1 11 6.7"/><path d="M9 19.500a3.4 3.4 0 0 1-.3-6.8 4.7 4.7 0 0 1 9 1 2.9 2.9 0 0 1 0 5.800z"/>'),
    cloud: svg('<g transform="translate(0 1.5)">' + cloud + "</g>"),
    showers: svg('<g transform="translate(0 -1.5)">' + cloud + '</g><path d="M10 18l-.7 2M14.5 18l-.7 2"/>'),
    rain: svg('<g transform="translate(0 -2)">' + cloud + '</g><path d="M8 17l-1.3 4M12.3 17 11 21M16.6 17l-1.3 4"/>'),
    snow: svg('<g transform="translate(0 -2)">' + cloud + '</g><path d="M8 18v.01M12 18v.01M16 18v.01M10 21v.01M14 21v.01" stroke-width="2.4"/>'),
    thunder: svg('<g transform="translate(0 -2)">' + cloud + '</g><path d="M12.5 14.5 10 18.300h3.500L11.5 22"/>'),
    fog: svg('<path d="M4 8h13M7 12h13M4 16h11M18 16h2"/>'),
  };
})();
const WX_WORD = { sun: "Sunny", part: "Sunny spells", cloud: "Cloudy", showers: "Light rain", rain: "Rain", snow: "Snow or sleet", thunder: "Thunder", fog: "Fog" };
const WX_WINDY = 25; // mph at which wind is picked out
const wx = { spot: null, data: null, error: false, busy: false };
try { Object.assign(wx, JSON.parse(store.get("foner.weather") || "{}")); } catch { /* start fresh */ }
const saveWx = () => store.set("foner.weather", JSON.stringify({ spot: wx.spot, data: wx.data }));
const wxDays = () => (wx.data?.days || []).filter((d) => d.day >= todayKey()).slice(0, 7);
const wxRain = (d) => (d.rain >= 0.2 ? `${d.rain < 1 ? "<1" : Math.round(d.rain)}mm` : "Dry");
const wxSay = (d) => `${WX_WORD[d.sky]}, ${d.temp} degrees, ${d.rain >= 0.2 ? `${d.rain} millimetres of rain` : "dry"}, wind ${d.wind} miles an hour`;
const wxSlot = (k, small = false) => `<span class="wx" data-wx="${k}" ${small ? "data-small" : ""}></span>`;

// The forecast's licence needs this credit. It can sit on a page of its own, as long as that's easy to find.
const wxCredit = () => `<section class="section"><div class="section-head"><h2>Credits</h2></div>
      <div class="card panel-pad"><p class="small">Weather is based on data from <a href="https://www.met.no/en" target="_blank" rel="noopener">MET Norway</a>, used under <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>.</p></div></section>`;

function weatherCard() {
  const head = (extra = "") => `<div class="section-head"><h2 id="wx-h">Weather</h2>${extra}</div>`;
  if (!wx.spot) return `${head()}<div class="card panel-pad stack"><p class="small">See the next 7 days where you work${webOnly() ? "" : ", next to your bookings"}.</p>
      <div class="ns-acts"><button class="btn primary" data-wx-here>${I.map}Use my location</button><button class="btn" data-wx-type>Type a town or postcode</button></div></div>`;
  const change = `<button class="link small" data-wx-type aria-label="Change weather location from ${esc(wx.spot.name || "your area")}">${esc(wx.spot.name || "Your area")}, change</button>`;
  const days = wxDays();
  if (!days.length) return `${head(change)}<div class="card panel-pad"><p class="small muted">${wx.error ? 'Couldn\'t get the forecast. <button class="link" data-wx-again>Try again</button>' : "Getting the forecast"}</p></div>`;
  return `${head(change)}<div class="card wx-card"><ol class="wx-week">${days.map((d) => {
    const date = new Date(`${d.day}T12:00:00Z`), wd = (weekday) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday }).format(date);
    return `<li><span class="sr-only">${d.day === todayKey() ? "Today" : wd("long")}: ${wxSay(d)}</span>
      <span aria-hidden="true" class="wx-d">${d.day === todayKey() ? "Today" : wd("short")}</span><span aria-hidden="true" class="wx-i wx-${d.sky}">${WX_ICON[d.sky]}</span>
      <span aria-hidden="true" class="wx-t">${d.temp}°</span><span aria-hidden="true" class="wx-r ${d.rain >= 0.2 ? "wet" : ""}">${wxRain(d)}</span>
      <span aria-hidden="true" class="wx-w ${d.wind >= WX_WINDY ? "windy" : ""}">${d.wind}mph</span></li>`;
  }).join("")}</ol>
    <p class="muted wx-by">Highest temperature, rain and strongest wind, 6am to 7pm.</p></div>`;
}

// Fills the weather into whatever screen is showing, without redrawing the rest of it
function paintWeather() {
  const box = document.getElementById("wx-card");
  if (box) box.innerHTML = weatherCard();
  const by = Object.fromEntries(wxDays().map((d) => [d.day, d]));
  document.querySelectorAll("[data-wx]").forEach((el) => {
    const d = by[el.dataset.wx];
    el.innerHTML = !d ? "" : `<span class="sr-only">${wxSay(d)}</span><span aria-hidden="true" class="wx-in"><span class="wx-${d.sky}">${WX_ICON[d.sky]}</span>${d.temp}°${
      "small" in el.dataset ? "" : ` <span class="${d.rain >= 0.2 ? "wet" : ""}">${wxRain(d)}</span> <span class="${d.wind >= WX_WINDY ? "windy" : ""}">${d.wind}mph</span>`}</span>`;
  });
  const note = document.getElementById("wx-note");
  if (note) note.innerHTML = !wx.spot ? `<button class="link" data-wx-here>Show the weather for your area</button>`
    : wxDays().length ? `Weather for ${esc(wx.spot.name || "your area")}, 6am to 7pm. <button class="link" data-wx-type>Change place</button>`
    : wx.error ? `Couldn't get the forecast. <button class="link" data-wx-again>Try again</button>` : "";
}
async function showWeather(force = false) {
  paintWeather();
  if (!wx.spot || wx.busy || (!force && wx.error && Date.now() - wx.error < 60000) || (wx.data && wx.data.until > Date.now())) return;
  wx.busy = true;
  const spot = wx.spot;
  try {
    const data = await billingFn("weather", { action: "forecast", lat: spot.lat, lon: spot.lon });
    if (wx.spot === spot) { wx.data = data; wx.error = false; if (!spot.name) spot.name = data.place; saveWx(); }
  } catch (e) { console.error(e); wx.error = Date.now(); }
  wx.busy = false;
  if (wx.spot !== spot) return showWeather(true); // the place changed while this was loading
  paintWeather();
}
function setSpot(spot) {
  // About a kilometre is plenty for a forecast, so never keep anything closer
  Object.assign(wx, { spot: { name: spot.name || null, lat: Number(spot.lat.toFixed(2)), lon: Number(spot.lon.toFixed(2)) }, data: null, error: false });
  saveWx(); showWeather(true);
}
function findMe(btn) {
  if (!navigator.geolocation) return placeSheet("This device can't share its location.");
  const label = btn.innerHTML;
  btn.disabled = true; btn.textContent = "Finding you";
  navigator.geolocation.getCurrentPosition(
    (p) => { document.querySelector(".scrim")?.remove(); setSpot({ lat: p.coords.latitude, lon: p.coords.longitude }); },
    (e) => { btn.disabled = false; btn.innerHTML = label; document.querySelector(".scrim")?.remove(); placeSheet(e.code === 1 ? "foner isn't allowed to see your location. You can change that in your phone's settings, or type it here." : "Couldn't find where you are. Type it here instead."); },
    { timeout: 12000, maximumAge: 600000 },
  );
}
function placeSheet(why = "") {
  openSheet({
    title: "Where do you work?", intro: why || "This is only used to get your weather.",
    body: `${fld("Town or postcode", '<input class="input" name="q" maxlength="60" autocomplete="off" required>')}<div id="wx-picks" class="stack" role="status"></div>
      ${why ? "" : `<div><button type="button" class="btn small" data-wx-here>${I.map}Use my location</button></div>`}`,
    submit: "Show weather",
    onSubmit: async (fd) => {
      const picks = document.getElementById("wx-picks");
      try {
        const { places } = await billingFn("weather", { action: "find", q: String(fd.get("q")) });
        if (places.length === 1) { setSpot(places[0]); return true; }
        picks.innerHTML = `<p class="small">Which one?</p>${places.map((p) => `<button type="button" class="btn" data-wx-pick="${esc(JSON.stringify(p))}">${esc(p.name)}${p.area ? `, ${esc(p.area)}` : ""}</button>`).join("")}`;
      } catch (e) { picks.innerHTML = `<p class="small danger">${esc(e.message)}</p>`; }
      return false;
    },
  });
}
function wxClick(t) {
  const d = t.dataset;
  if ("wxHere" in d) { findMe(t); return true; }
  if ("wxType" in d) { placeSheet(); return true; }
  if ("wxAgain" in d) { t.disabled = true; showWeather(true); return true; }
  if (d.wxPick) { document.querySelector(".scrim")?.remove(); setSpot(JSON.parse(d.wxPick)); return true; }
  return false;
}

// ---------- Money ----------
const PERIODS = [["month", "This month"], ["last", "Last month"], ["year", "This year"], ["all", "All time"]];
function periodRange(p) {
  const tk = todayKey();
  const m0 = `${tk.slice(0, 7)}-01`;
  if (p === "month") return [m0, addDays(tk, 1), 1];
  if (p === "last") {
    const d = new Date(`${m0}T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1);
    return [d.toISOString().slice(0, 10), m0, 1];
  }
  if (p === "year") return [`${tk.slice(0, 4)}-01-01`, addDays(tk, 1), Number(tk.slice(5, 7))];
  const since = dayKey(new Date(client()?.created_at || Date.now()));
  const months = Math.max(1, (Number(tk.slice(0, 4)) - Number(since.slice(0, 4))) * 12 + Number(tk.slice(5, 7)) - Number(since.slice(5, 7)) + 1);
  return ["0000-01-01", "9999-12-31", months];
}
// ---------- website numbers (clients whose site is tracked: web_sites.client_id) ----------
const webCache = new Map();
async function loadWeb(days) {
  const key = `${state.clientId}:${days}`;
  const hit = webCache.get(key);
  if (hit && Date.now() - hit.at < 180000) return hit.data;
  const { data, error } = await sb.functions.invoke("stats", { body: { client_id: state.clientId, days } });
  if (error || !data?.ok) throw new Error("stats");
  webCache.set(key, { at: Date.now(), data });
  return data;
}
const WEB_CHANNEL = { direct: "Typed in or bookmarked", google: "Google", ig: "Instagram", facebook: "Facebook", "paid: meta": "Facebook and Instagram adverts" };
const webChannel = (n) => WEB_CHANNEL[String(n).toLowerCase()] || String(n).replace(/^Paid: /i, "Adverts: ");
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const pageName = (p) => {
  const x = String(p || "").split("?")[0].replace(/^\/+|\/+$/g, "").replace(/\.html?$/i, "").replace(/^index$/i, "");
  return x ? cap(x.split("/").pop().replace(/[-_]+/g, " ")) : "Home page";
};
async function renderWebHome() {
  const box = document.getElementById("web-home");
  if (!box) return;
  try {
    const d = await loadWeb(7);
    if (!d.site || !document.body.contains(box)) return;
    box.innerHTML = `<section class="section" aria-labelledby="w-h">
      <div class="section-head"><h2 id="w-h">Your website</h2><a href="#/website">More</a></div>
      <a class="card month web-home" href="#/website">
        <div class="row">
          <div><div class="num">${d.totals.visitors}</div><div class="lbl">visitors</div></div>
          <div><div class="num">${d.totals.enquiries}</div><div class="lbl">forms sent</div></div>
          <div><div class="num">${d.today.visitors}</div><div class="lbl">today</div></div>
        </div>
        <span class="small muted">Last 7 days on ${esc(d.site.domain)}</span>
      </a></section>`;
  } catch { /* no site or offline: leave Home as it is */ }
}
async function viewWebsite() {
  const days = state.webDays || 30;
  let d;
  try { d = await loadWeb(days); } catch {
    return shell("website", `<h1 style="margin-bottom:14px">Your website</h1><div class="err-box" role="alert">Couldn't load your website numbers. Check your connection and try again.</div>`);
  }
  if (!d.site) return shell("website", `<h1 style="margin-bottom:14px">Your website</h1><div class="card empty"><h3>No website linked yet</h3><p>If foner looks after your website, email <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> and Jake will link it here.</p></div>`);
  const t = d.totals;
  const list = (rows, label, fmt = (x) => esc(x)) => rows.length
    ? `<div class="card">${rows.map((r) => `<div class="web-row"><span>${fmt(r.name ?? r.path)}</span><strong>${r.count ?? r.views}</strong></div>`).join("")}</div>`
    : `<div class="card panel-pad"><p class="muted small">No ${label} yet for this period.</p></div>`;
  const forms = d.enquiries || [];
  return shell("website", `
    <div class="page-head"><h1>Your website</h1><a class="btn ghost small" href="https://${esc(d.site.domain)}" target="_blank" rel="noopener">Open site</a></div>
    <p class="lede">${esc(d.site.domain)}</p>
    <div class="filters" role="group" aria-label="Period">${[[7, "7 days"], [30, "30 days"], [90, "90 days"]].map(([k, l]) => `<button data-web-days="${k}" aria-pressed="${days === k}">${l}</button>`).join("")}</div>
    <div class="card month">
      <div class="row">
        <div><div class="num">${t.visitors}</div><div class="lbl">visitors</div></div>
        <div><div class="num">${t.enquiries}</div><div class="lbl">forms sent</div></div>
        <div><div class="num">${pct(t.enquiries, t.visitors)}%</div><div class="lbl">of visitors got in touch</div></div>
        <div><div class="num">${t.pageviews}</div><div class="lbl">pages viewed</div></div>
      </div>
      <span class="small muted">${pct(t.bounced, t.visitors)}% of visitors only looked at one page. Today so far: ${d.today.visitors} ${d.today.visitors === 1 ? "visitor" : "visitors"}.</span>
    </div>
    <section class="section"><div class="section-head"><h2>Where visitors came from</h2></div>${list(d.channels, "visitors", (n) => esc(webChannel(n)))}</section>
    <section class="section"><div class="section-head"><h2>Most viewed pages</h2></div>${list(d.pages, "page views", (p) => esc(pageName(p)))}</section>
    <section class="section"><div class="section-head"><h2>Phone or computer</h2></div>${list(d.devices, "visitors", (n) => esc(cap(n)))}</section>
    <section class="section"><div class="section-head"><h2>Website forms</h2><a href="#/calls" data-filter-go="${webOnly() ? "all" : "website"}">See them all</a></div>
      ${forms.length ? `<div class="card">${forms.slice(0, 5).map((f) => `<div class="web-row"><span><strong>${esc(f.name || "Someone")}</strong> <span class="muted small">${esc(f.services || "")}</span></span><span class="muted small">${ago(f.created_at)}</span></div>`).join("")}</div>`
        : `<div class="card panel-pad"><p class="muted small">No forms sent in this period.</p></div>`}
    </section>
    <p class="muted small" style="margin-top:14px">Counted since ${d.site.since ? new Date(d.site.since).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : "the site was linked"}. Visitors are counted once a day each. Spam forms are left out.</p>`);
}

function viewMoney() {
  const c = client();
  const [from, to, months] = periodRange(state.moneyPeriod);
  const inP = (k) => k && k >= from && k < to;
  const fj = state.jobs.filter((j) => j.from_foner);
  const calls = state.calls.filter((x) => live(x) && x.kind !== "silent" && inP(dayKey(new Date(x.started_at))));
  const enquiries = fj.filter((j) => inP(dayKey(new Date(j.created_at))));
  const quoted = fj.filter((j) => inP(j.quoted_at));
  const won = fj.filter((j) => inP(j.won_at));
  const lost = fj.filter((j) => j.stage === "lost" && inP(j.lost_at) && j.quote_amount != null);
  const wonSum = won.reduce((s, j) => s + jobValue(j), 0);
  const quotedSum = quoted.reduce((s, j) => s + Number(j.quote_amount || 0), 0);
  const decided = won.length + lost.length;
  const winRate = decided ? Math.round((won.length / decided) * 100) : null;
  const avg = won.length ? wonSum / won.length : null;
  const waiting = state.jobs.filter((j) => j.stage === "quoted");
  const waitingSum = waiting.reduce((s, j) => s + Number(j.quote_amount || 0), 0);
  const price = Number(c?.monthly_price || 0);
  const cost = price * months;
  const roi = cost > 0 && wonSum > 0
    ? `That's ${Math.round(wonSum / cost)}× what foner cost you (${gbp(cost)}).`
    : price === 0 && wonSum > 0 ? `You're on a free trial. At £49 a month, that would be ${Math.round(wonSum / (49 * months))}× the cost.` : "";
  const label = PERIODS.find((p) => p[0] === state.moneyPeriod)[1].toLowerCase();
  const max = Math.max(calls.length, 1);
  const bar = (n, l) => `<div class="fun"><div class="fun-row"><span>${l}</span><strong>${n}</strong></div><div class="meter"><span style="width:${Math.round((n / max) * 100)}%"></span></div></div>`;

  // All leads by source (jobs created in the period)
  const all = state.jobs.filter((j) => inP(dayKey(new Date(j.created_at))));
  const bySrc = {};
  for (const j of all) {
    const s = j.from_foner ? "foner_call" : customerById(j.customer_id)?.source || "other";
    const r = (bySrc[s] ||= { n: 0, won: 0 });
    r.n++; if (["won", "booked", "completed"].includes(j.stage)) r.won += jobValue(j);
  }

  return shell("money", `
    <section class="band"><div class="band-inner">
      <p class="hello">What foner made you, ${esc(label)}</p>
      <h1 class="headline"><span class="n">${gbp(wonSum)}</span>won from calls foner answered</h1>
      ${roi ? `<p class="roi">${roi}</p>` : ""}
    </div></section>
    <div class="page lift">
      <div class="card panel-pad">
        <div class="filters" role="group" aria-label="Period" style="padding-bottom:12px">${PERIODS.map(([k, l]) => `<button data-period="${k}" aria-pressed="${state.moneyPeriod === k}">${l}</button>`).join("")}</div>
        <div class="figs">
          <div><div class="num">${gbp(quotedSum)}</div><div class="lbl">quoted</div></div>
          <div><div class="num">${gbp(wonSum)}</div><div class="lbl">won</div></div>
          <div><div class="num">${winRate == null ? "–" : winRate + "%"}</div><div class="lbl">of decided quotes won</div></div>
          <div><div class="num">${avg == null ? "–" : gbp(avg)}</div><div class="lbl">average job won</div></div>
        </div>
      </div>
      <section class="section"><div class="section-head"><h2>From call to cash</h2></div>
        <div class="card panel-pad funnel">
          ${bar(calls.length, "Calls answered")}${bar(enquiries.length, "Enquiries")}${bar(quoted.length, "Quoted")}${bar(won.length, "Won")}
        </div>
        ${waiting.length ? `<p class="lede" style="margin-top:10px">${gbp(waitingSum)} in ${waiting.length} ${waiting.length === 1 ? "quote is" : "quotes are"} still waiting for an answer. <a href="#/jobs" data-jfilter-go="quoted">Chase them</a></p>` : ""}
      </section>
      <section class="section"><div class="section-head"><h2>Where your work comes from</h2></div>
        <div class="card">${Object.keys(bySrc).length ? Object.entries(bySrc).sort((a, b) => b[1].won - a[1].won || b[1].n - a[1].n).map(([s, r]) => `<div class="setting"><div class="row"><span>${esc(SOURCES[s] || s)}</span><span><strong>${gbp(r.won)}</strong> <span class="muted small">from ${r.n} ${r.n === 1 ? "lead" : "leads"}</span></span></div></div>`).join("") : '<div class="empty"><p>No leads in this period yet.</p></div>'}</div>
        <p class="muted small" style="margin-top:8px">Only jobs that started with a call foner answered count towards the figure at the top.</p>
      </section>
    </div>`, { bare: true });
}

function viewSettings() {
  const links = webOnly() ? [
    ["#/billing", I.money, "Plan and billing", "Your plan, payments and invoices"],
    ["#/account", I.gear, "Account", `${client()?.push_enabled ? "Notifications, password" : "Password"}, home screen and help`],
  ] : [
    ...(agentTab() ? [] : [["#/agent", I.agent, "Receptionist", "Opening line, voice, what it knows and change requests"]]),
    ...(invoicing() ? [["#/payments", I.money, "Getting paid", "Who owes you, card payments and bank details"]] : []),
    ...(teamOn() ? [["#/team", I.account, "Workers", "Give people their own login and diary"]] : []),
    ["#/billing", I.money, "Plan and billing", "Your plan, payments and invoices"],
    ["#/account", I.gear, "Account", "Notifications, password, home screen and help"],
  ];
  const admin = state.isAdmin ? [
    ["#/admin", I.admin, "Admin", "Requests from every business"],
    ["#/proclean", I.phone, "ProClean", "Chris's login, demo calls and portal"],
    ["#/qa", I.qa, "Call QA", "Fixes the nightly call review wants you to approve"],
    ["#/ads", I.ads, "Ads", "Which adverts bring sign-ups and customers"],
  ] : [];
  const card = (ls) => `<div class="card">${ls.map(([h, i, t, sub]) =>
    `<a class="morelink" href="${h}">${i}<span><strong>${t}</strong><span class="muted small">${sub}</span></span>${I.next}</a>`).join("")}</div>`;
  return shell("settings", `<h1 style="margin-bottom:14px">Settings</h1>${card(links)}${admin.length ? `<section class="section"><div class="section-head"><h2>foner admin</h2></div>${card(admin)}</section>` : ""}`);
}
function viewBilling() {
  const c = client();
  return shell("billing", `
    <h1 style="margin-bottom:14px">Plan and billing</h1>
    <div class="card">
      <div class="setting"><span class="k">Business</span><p class="v">${esc(c?.business_name || "")}</p></div>
      <div class="setting"><span class="k">Plan</span><p class="v">${esc(c?.plan_name || "")}${webOnly() ? (c?.price_lookup_key ? `, £${Number(c.monthly_price || 0)} a month` : "") : `, ${c?.plan_minutes || 60} call minutes a month`}</p></div>
    </div>
    ${billingVisible() ? `<section class="section">
      <div class="section-head"><h2>Billing</h2></div>
      <div class="card panel-pad stack" id="billing-card"><p class="muted small">Checking your plan…</p></div>
    </section>` : `<p class="muted small" style="margin-top:10px">To change your plan or ask about a payment, email <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.</p>`}`);
}

// ---------- Sheets ----------
function closeSheets() { document.querySelectorAll(".scrim").forEach((s) => s.remove()); }

async function closeOpenEvents(jobId, kinds) {
  const open = state.events.filter((e) => e.job_id === jobId && !e.done && kinds.includes(e.kind));
  for (const e of open) await save("events", e.id, { done: true });
}

function stepSheet(step, job) {
  const cu = customerById(job.customer_id);
  const addr = job.address || cu?.address || null;
  const tk = todayKey();
  const after = async () => { await loadCRM(true); route(); return true; };
  if (step === "visit") {
    return openSheet({
      title: "Book quote visit", intro: `${esc(custName(cu))}${addr ? `, ${esc(addr)}` : ""}`,
      body: `<div class="two">${fld("Date", `<input class="input" type="date" name="d" required value="${addDays(tk, 1)}">`)}${fld("Time", `<input class="input" type="time" name="t" required value="17:00">`)}</div>
        ${fld("How long", `<select class="input" name="len">${opt(30, "30 minutes", true)}${opt(60, "1 hour")}${opt(90, "1½ hours")}</select>`)}${whoField()}`,
      submit: "Book visit",
      onSubmit: async (fd) => {
        const start = londonISO(fd.get("d"), fd.get("t"));
        const end = new Date(new Date(start).getTime() + Number(fd.get("len")) * 60000).toISOString();
        if (!(await create("events", { kind: "quote_visit", job_id: job.id, customer_id: cu?.id, starts_at: start, ends_at: end, address: addr, title: job.service, ...whoRow(fd) }))) return false;
        await save("jobs", job.id, { stage: "visit_booked" });
        toast("Quote visit booked.");
        return after();
      },
    });
  }
  if (step === "quote") return priceSheet(job);
  if (step === "won") {
    return openSheet({
      title: "Mark as won", intro: `${esc(custName(cu))} said yes.`,
      body: `${fld("Accepted amount (£)", `<input class="input" type="number" name="amt" inputmode="decimal" min="0" step="1" required value="${job.won_amount ?? job.quote_amount ?? ""}">`, "Change it if you agreed a different price.")}
        ${fld("Won on", `<input class="input" type="date" name="d" required value="${tk}">`)}
        <div class="two">${fld("Job date", `<input class="input" type="date" name="jd">`, "Optional")}${fld("Days", `<input class="input" type="number" name="days" min="1" max="30" value="1">`)}</div>${whoField()}`,
      submit: "Mark as won",
      onSubmit: async (fd) => {
        const amt = Number(fd.get("amt")), jd = fd.get("jd");
        if (!(await save("jobs", job.id, { stage: jd ? "booked" : "won", won_amount: amt, won_at: fd.get("d"), job_date: jd || null }))) return false;
        await closeOpenEvents(job.id, ["callback"]);
        if (jd) await create("events", { kind: "job", job_id: job.id, customer_id: cu?.id, all_day: true, starts_at: noonISO(jd), ends_at: noonISO(addDays(jd, Math.max(1, Number(fd.get("days")) || 1))), address: addr, title: job.service, ...whoRow(fd) });
        toast(`Won: ${gbp(amt)}.`);
        return after();
      },
    });
  }
  if (step === "book") {
    return openSheet({
      title: "Book the job", intro: esc(custName(cu)),
      body: `<div class="two">${fld("Start date", `<input class="input" type="date" name="jd" required value="${job.job_date || addDays(tk, 7)}">`)}${fld("Days", `<input class="input" type="number" name="days" min="1" max="30" value="1">`)}</div>${whoField()}`,
      submit: "Book job",
      onSubmit: async (fd) => {
        const jd = fd.get("jd");
        if (!(await save("jobs", job.id, { stage: "booked", job_date: jd, won_at: job.won_at || tk }))) return false;
        await create("events", { kind: "job", job_id: job.id, customer_id: cu?.id, all_day: true, starts_at: noonISO(jd), ends_at: noonISO(addDays(jd, Math.max(1, Number(fd.get("days")) || 1))), address: addr, title: job.service, ...whoRow(fd) });
        toast("Job booked.");
        return after();
      },
    });
  }
  if (step === "complete") {
    return openSheet({
      title: "Mark completed", intro: esc(custName(cu)),
      body: fld("Completed on", `<input class="input" type="date" name="d" required value="${tk}">`),
      submit: "Mark completed",
      onSubmit: async (fd) => {
        if (!(await save("jobs", job.id, { stage: "completed", completed_at: fd.get("d"), won_at: job.won_at || fd.get("d") }))) return false;
        await closeOpenEvents(job.id, ["job", "callback", "quote_visit"]);
        toast("Job completed.");
        return after();
      },
    });
  }
  if (step === "lost") {
    return openSheet({
      title: "Mark as lost", intro: "Knowing why helps you price and follow up better.",
      body: `${fld("Reason", `<select class="input" name="r">${LOST_REASONS.map((r, i) => opt(r, r, i === 0)).join("")}</select>`)}
        ${fld("Note", `<input class="input" name="n" maxlength="200" placeholder="Optional">`)}`,
      submit: "Mark as lost",
      onSubmit: async (fd) => {
        const reason = [fd.get("r"), String(fd.get("n") || "").trim()].filter(Boolean).join(": ");
        if (!(await save("jobs", job.id, { stage: "lost", lost_reason: reason, lost_at: tk }))) return false;
        await closeOpenEvents(job.id, ["callback", "quote_visit"]);
        toast("Marked as lost.");
        return after();
      },
    });
  }
}

function addJobSheet({ customerId = null, callId = null, customerOnly = false } = {}) {
  const cu = customerById(customerId);
  const call = state.calls.find((c) => c.id === callId) || null;
  const srcSel = (cur) => `<select class="input" name="src">${Object.entries(SOURCES).map(([k, l]) => opt(k, l, k === cur)).join("")}</select>`;
  const contact = cu ? "" : `
    ${fld("Name", `<input class="input" name="name" autocomplete="off" value="${esc(call?.caller_name || "")}">`)}
    ${fld("Phone", `<input class="input" name="phone" type="tel" value="${esc(call ? numberOf(call) : "")}">`)}
    ${fld("Address", `<input class="input" name="address" value="${esc(call?.address || "")}">`)}
    ${fld("Email", `<input class="input" name="email" type="email" value="${esc(call?.caller_email || "")}">`, "Optional")}
    ${fld("Where they came from", srcSel(call ? "foner_call" : "phone"))}`;
  const jobFields = `
    ${fld("Job", `<input class="input" name="service" placeholder="e.g. Roof clean and treatment" value="${esc(call?.service || "")}">`)}
    ${cu ? fld("Address", `<input class="input" name="jaddress" value="${esc(cu.address || "")}">`) : ""}
    ${fld("Notes", `<textarea name="notes" style="min-height:64px">${esc(call?.notes || "")}</textarea>`, "Optional")}`;
  openSheet({
    title: cu ? `New job for ${esc(custName(cu))}` : customerOnly ? "Add customer" : "Add customer and job",
    body: contact + (customerOnly
      ? `<label class="check"><input type="checkbox" name="withjob" data-toggle="jobfields"> Start a job for them too</label><div id="jobfields" hidden>${jobFields}</div>`
      : jobFields),
    submit: cu ? "Add job" : "Save",
    onSubmit: async (fd) => {
      let customer = cu;
      if (!customer) {
        const name = String(fd.get("name") || "").trim(), phone = String(fd.get("phone") || "").trim();
        if (!name && !phone) { toast("Add a name or phone number."); return false; }
        const match = phone ? state.customers.find((x) => normPhone(x.phone) && normPhone(x.phone) === normPhone(phone)) : null;
        customer = match || await create("customers", {
          name: name || null, phone: phone || null, address: String(fd.get("address") || "").trim() || null,
          email: String(fd.get("email") || "").trim() || null, source: fd.get("src") || "other",
        });
        if (!customer) return false;
        if (match) toast(`${esc(custName(match))} is already a customer, so the job was added to them.`);
      }
      const wantJob = !customerOnly || fd.get("withjob");
      if (!wantJob) { closeSheets(); location.hash = `#/customers/${customer.id}`; return true; }
      const job = await create("jobs", {
        customer_id: customer.id, service: String(fd.get("service") || "").trim() || null,
        address: String(fd.get("jaddress") || fd.get("address") || "").trim() || customer.address || null,
        notes: String(fd.get("notes") || "").trim() || null, from_foner: !!call, first_call_id: call?.id || null,
      });
      if (!job) return false;
      if (call) {
        await sb.from("calls").update({ customer_id: customer.id, job_id: job.id }).eq("id", call.id);
        Object.assign(call, { customer_id: customer.id, job_id: job.id });
      }
      closeSheets();
      location.hash = `#/jobs/${job.id}`;
      return true;
    },
  });
}

function editJobSheet(job) {
  openSheet({
    title: "Edit job",
    body: `${fld("Job", `<input class="input" name="service" value="${esc(job.service || "")}">`)}
      ${fld("Address", `<input class="input" name="address" value="${esc(job.address || "")}">`)}
      <div class="two">${fld("Quote (£)", `<input class="input" type="number" min="0" step="1" name="qa" value="${job.quote_amount ?? ""}">`)}${fld("Sent on", `<input class="input" type="date" name="qd" value="${job.quoted_at || ""}">`)}</div>
      <div class="two">${fld("Accepted (£)", `<input class="input" type="number" min="0" step="1" name="wa" value="${job.won_amount ?? ""}">`)}${fld("Won on", `<input class="input" type="date" name="wd" value="${job.won_at || ""}">`)}</div>
      <div class="two">${fld("Job date", `<input class="input" type="date" name="jd" value="${job.job_date || ""}">`)}${fld("Completed", `<input class="input" type="date" name="cd" value="${job.completed_at || ""}">`)}</div>
      ${fld("Notes", `<textarea name="notes" style="min-height:72px">${esc(job.notes || "")}</textarea>`)}`,
    submit: "Save",
    onSubmit: async (fd) => {
      const num = (k) => (String(fd.get(k) || "").trim() === "" ? null : Number(fd.get(k)));
      const dt = (k) => fd.get(k) || null;
      const ok = await save("jobs", job.id, {
        service: String(fd.get("service") || "").trim() || null, address: String(fd.get("address") || "").trim() || null,
        quote_amount: num("qa"), quoted_at: dt("qd"), won_amount: num("wa"), won_at: dt("wd"),
        job_date: dt("jd"), completed_at: dt("cd"), notes: String(fd.get("notes") || "").trim() || null,
      });
      if (ok) { toast("Job saved."); route(); }
      return !!ok;
    },
  });
}

function editCustomerSheet(cu) {
  openSheet({
    title: "Edit customer",
    body: `${fld("Name", `<input class="input" name="name" value="${esc(cu.name || "")}">`)}
      ${fld("Phone", `<input class="input" type="tel" name="phone" value="${esc(cu.phone || "")}">`)}
      ${fld("Email", `<input class="input" type="email" name="email" value="${esc(cu.email || "")}">`)}
      ${fld("Address", `<input class="input" name="address" value="${esc(cu.address || "")}">`)}
      ${fld("Where they came from", `<select class="input" name="src">${Object.entries(SOURCES).map(([k, l]) => opt(k, l, k === cu.source)).join("")}</select>`)}
      ${fld("Notes", `<textarea name="notes" style="min-height:72px">${esc(cu.notes || "")}</textarea>`)}`,
    submit: "Save",
    onSubmit: async (fd) => {
      const v = (k) => String(fd.get(k) || "").trim() || null;
      const ok = await save("customers", cu.id, { name: v("name"), phone: v("phone"), email: v("email"), address: v("address"), source: fd.get("src"), notes: v("notes") });
      if (ok) { toast("Customer saved."); route(); }
      return !!ok;
    },
  });
}

// Correct what the receptionist heard on a call (names, numbers and addresses are easy to mishear).
const QUOTE_METHODS = ["Photos by WhatsApp", "Photos by email", "In-person visit"];
function editCallSheet(c, after) {
  const cu = customerById(c.customer_id);
  const job = jobById(c.job_id);
  const oldNum = numberOf(c);
  const quoteOpts = [...(c.quote_method && !QUOTE_METHODS.includes(c.quote_method) ? [c.quote_method] : []), ...QUOTE_METHODS];
  openSheet({
    title: "Edit call details",
    intro: "Fix anything the receptionist misheard. The summary, transcript and recording stay as they were.",
    body: `${fld("Name", `<input class="input" name="name" autocomplete="off" value="${esc(c.caller_name || "")}">`)}
      ${fld("Number", `<input class="input" type="tel" name="number" value="${esc(c.caller_number || "")}">`, c.caller_id_number ? "Blank uses the number they rang from" : "")}
      ${fld("Address", `<input class="input" name="address" value="${esc(c.address || "")}">`)}
      ${fld("Email", `<input class="input" type="email" name="email" value="${esc(c.caller_email || "")}">`)}
      ${fld("Job", `<input class="input" name="service" value="${esc(c.service || "")}">`)}
      ${fld("Quote by", `<select class="input" name="quote"><option value=""></option>${quoteOpts.map((q) => opt(q, q, q === c.quote_method)).join("")}</select>`)}
      ${fld("Visit days", `<input class="input" name="visit" value="${esc(c.visit_preference || "")}">`)}
      ${fld("Notes", `<textarea name="notes" style="min-height:72px">${esc(c.notes || "")}</textarea>`)}
      ${cu || job ? `<label class="check"><input type="checkbox" name="sync" checked> Also fix ${cu && job ? "their customer record and job" : cu ? "their customer record" : "the linked job"}</label>` : ""}`,
    submit: "Save",
    onSubmit: async (fd) => {
      const v = (k) => String(fd.get(k) || "").trim() || null;
      const patch = {
        caller_name: v("name"), caller_number: v("number"), address: v("address"), caller_email: v("email"),
        service: v("service"), quote_method: v("quote"), visit_preference: v("visit"), notes: v("notes"),
      };
      const saved = await save("calls", c.id, patch);
      if (!saved) return false;
      if (fd.get("sync")) {
        // Only touch a customer/job field if it's empty or still holds the value the call had (i.e. the
        // mistake that came from this call), so anything corrected separately is never overwritten.
        const same = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
        const samePhone = (a, b) => normPhone(a) === normPhone(b);
        const newNum = numberOf(saved);
        const fix = (cur, oldV, newV, eq = same) => (!cur || eq(cur, oldV)) && !eq(oldV, newV) ? newV : undefined;
        const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined));
        if (cu) {
          const p = clean({
            name: fix(cu.name, c.caller_name, saved.caller_name), phone: fix(cu.phone, oldNum, newNum, samePhone),
            email: fix(cu.email, c.caller_email, saved.caller_email), address: fix(cu.address, c.address, saved.address),
          });
          if (Object.keys(p).length) await save("customers", cu.id, p);
        }
        if (job) {
          const p = clean({ address: fix(job.address, c.address, saved.address), service: fix(job.service, c.service, saved.service) });
          if (Object.keys(p).length) await save("jobs", job.id, p);
        }
      }
      toast("Call details saved.");
      if (after) after(); else route();
      return true;
    },
  });
}

function eventSheet(ev, { jobId = null, day = null } = {}) {
  const job = jobById(ev?.job_id || jobId);
  const cuId = ev?.customer_id || job?.customer_id || "";
  const startKey = ev ? eventDays(ev)[0] : day || todayKey();
  const startTime = ev && !ev.all_day ? new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ev.starts_at)) : "09:00";
  const lenMin = ev && !ev.all_day && ev.ends_at ? Math.round((new Date(ev.ends_at) - new Date(ev.starts_at)) / 60000) : 60;
  const days = ev?.all_day ? eventDays(ev).length : 1;
  const allDay = ev ? ev.all_day : false;
  const custOpts = `<option value="">No customer</option>` + [...state.customers].sort((a, b) => custName(a).localeCompare(custName(b)))
    .map((c) => opt(c.id, custName(c), c.id === cuId)).join("");
  openSheet({
    title: ev ? "Booking" : "Add booking",
    body: `${fld("Type", `<select class="input" name="kind">${Object.entries(EVENT_KIND).map(([k, l]) => opt(k, l, k === (ev?.kind || (job?.stage === "won" ? "job" : "quote_visit")))).join("")}</select>`)}
      ${fld("Customer", `<select class="input" name="cust">${custOpts}</select>`)}
      <div class="two">${fld("Date", `<input class="input" type="date" name="d" required value="${startKey}">`)}${fld("Time", `<input class="input" type="time" name="t" value="${startTime}" ${allDay ? "disabled" : ""}>`)}</div>
      <label class="check"><input type="checkbox" name="allday" data-allday ${allDay ? "checked" : ""}> All day</label>
      <div class="two">${fld("Length (minutes)", `<input class="input" type="number" min="15" step="15" name="len" value="${lenMin}">`)}${fld("Days", `<input class="input" type="number" min="1" max="30" name="days" value="${days}">`, "All-day only")}</div>
      ${whoField(ev?.worker_id)}
      ${fld("Title", `<input class="input" name="title" value="${esc(ev?.title || job?.service || "")}" placeholder="Optional">`)}
      ${fld("Address", `<input class="input" name="address" value="${esc(ev?.address || job?.address || customerById(cuId)?.address || "")}">`)}
      ${fld("Notes", `<textarea name="notes" style="min-height:64px">${esc(ev?.notes || "")}</textarea>`)}
      ${ev ? `<p class="small"><button type="button" class="link danger" data-ev-del="${ev.id}">Delete this booking</button></p>` : ""}`,
    submit: ev ? "Save" : "Add booking",
    onSubmit: async (fd) => {
      const ad = !!fd.get("allday");
      const d = fd.get("d");
      const cust = fd.get("cust") || null;
      let link = ev?.job_id || jobId || null;
      if (!link && cust) link = state.jobs.find((j) => j.customer_id === cust && OPEN_STAGES.includes(j.stage))?.id || null;
      const start = ad ? noonISO(d) : londonISO(d, fd.get("t") || "09:00");
      const end = ad ? noonISO(addDays(d, Math.max(1, Number(fd.get("days")) || 1)))
        : new Date(new Date(start).getTime() + Math.max(15, Number(fd.get("len")) || 60) * 60000).toISOString();
      const row = {
        kind: fd.get("kind"), customer_id: cust, job_id: link, all_day: ad, starts_at: start, ends_at: end,
        title: String(fd.get("title") || "").trim() || null, address: String(fd.get("address") || "").trim() || null,
        notes: String(fd.get("notes") || "").trim() || null,
        ...whoRow(fd),
      };
      const ok = ev ? await save("events", ev.id, row) : await create("events", row);
      if (!ok) return false;
      if (!ev && link) {
        const j = jobById(link);
        if (row.kind === "quote_visit" && j?.stage === "new") await save("jobs", link, { stage: "visit_booked" });
        if (row.kind === "job" && (j?.stage === "won" || j?.stage === "quoted" || j?.stage === "new" || j?.stage === "visit_booked"))
          await save("jobs", link, { stage: "booked", job_date: d, won_at: j.won_at || todayKey() });
      }
      state.events.sort((a, b) => a.starts_at.localeCompare(b.starts_at));
      toast(ev ? "Booking saved." : "Booking added.");
      route();
      return true;
    },
  });
}

async function setStage(job, stage) {
  const tk = todayKey();
  const patch = { stage };
  if (stage === "quoted" && !job.quoted_at) patch.quoted_at = tk;
  if (["won", "booked", "completed"].includes(stage) && !job.won_at) patch.won_at = tk;
  if (stage === "completed" && !job.completed_at) patch.completed_at = tk;
  if (stage === "lost" && !job.lost_at) patch.lost_at = tk;
  if (await save("jobs", job.id, patch)) { toast(`Moved to ${STAGES[stage].toLowerCase()}.`); route(); }
}

// ---------- Prices: one box, one tap ----------
function priceSheet(job) {
  const cu = customerById(job.customer_id);
  const tk = todayKey();
  const chaseOpen = state.events.find((e) => e.job_id === job.id && e.kind === "callback" && !e.done);
  openSheet({
    title: job.quote_amount != null ? "Change price" : "Add price",
    intro: `${esc(custName(cu))}${job.service ? `, ${esc(job.service)}` : ""}`,
    body: `<label class="pricebox"><span class="sr-only">Price quoted in pounds</span><span class="pound" aria-hidden="true">£</span>
        <input type="number" name="amt" inputmode="decimal" min="0" step="any" required value="${job.quote_amount ?? ""}" placeholder="0" autocomplete="off" enterkeyhint="done"></label>
      <p class="muted small">Sent ${prettyDay(job.quoted_at || tk).toLowerCase()}. ${chaseOpen ? "Your chase reminder stays as it is." : "We'll remind you to chase it in 3 days."}</p>
      <details class="more-opts"><summary>Change date or reminder</summary>
        <div class="stack" style="margin-top:10px">
          ${fld("Sent on", `<input class="input" type="date" name="d" value="${job.quoted_at || tk}">`)}
          <label class="check"><input type="checkbox" name="chase" ${chaseOpen ? "" : "checked"}> ${chaseOpen ? "Add another chase reminder" : "Remind me to chase it"}</label>
          ${fld("Chase on", `<input class="input" type="date" name="cd" value="${addDays(tk, 3)}">`)}
        </div></details>`,
    submit: "Save price",
    onSubmit: async (fd) => {
      const amt = Math.round(Number(String(fd.get("amt")).replace(/[£,\s]/g, "")) * 100) / 100;
      if (!(amt >= 0) || String(fd.get("amt")).trim() === "") { toast("Type the price, for example 650."); return false; }
      const stage = ["won", "booked", "completed"].includes(job.stage) ? job.stage : "quoted";
      if (!(await save("jobs", job.id, { stage, quote_amount: amt, quoted_at: fd.get("d") || job.quoted_at || tk }))) return false;
      const past = state.events.filter((e) => e.job_id === job.id && e.kind === "quote_visit" && !e.done && new Date(e.starts_at) < new Date());
      for (const e of past) await save("events", e.id, { done: true });
      if (stage === "quoted" && fd.get("chase") && fd.get("cd")) {
        await create("events", { kind: "callback", job_id: job.id, customer_id: cu?.id, all_day: true, starts_at: noonISO(fd.get("cd")), ends_at: noonISO(addDays(fd.get("cd"), 1)), title: `Chase quote (${gbp(amt)})` });
      } else if (chaseOpen) {
        await save("events", chaseOpen.id, { title: `Chase quote (${gbp(amt)})` });
      }
      toast(`Price saved: ${gbp(amt)}.`);
      route();
      return true;
    },
  });
  // Put the cursor straight in the price box
  setTimeout(() => document.querySelector('.pricebox input')?.focus(), 60);
}

async function acceptQuote(job) {
  const amt = job.quote_amount;
  if (!(await save("jobs", job.id, { stage: "won", won_amount: amt, won_at: todayKey() }))) return;
  await closeOpenEvents(job.id, ["callback"]);
  toast(`Won ${gbp(amt)}. <button class="link" style="color:inherit" data-step="book" data-job="${job.id}">Book the job date</button>`, 7000);
  route();
}

// The price line shown wherever a job appears
function priceStrip(job) {
  if (!job) return "";
  if (job.stage === "lost") return `<div class="pricebar is-lost"><span>Lost${job.lost_reason ? `: ${esc(job.lost_reason)}` : ""}</span></div>`;
  if (["won", "booked", "completed"].includes(job.stage)) {
    return `<div class="pricebar is-won"><span class="amt">${gbp(jobValue(job))}</span><span class="pb-label">${job.stage === "completed" ? "done and won" : "won"}</span>
      ${job.stage === "won" ? `<button class="btn small primary" data-step="book" data-job="${job.id}">Book the job</button>` : ""}</div>`;
  }
  if (job.quote_amount != null) {
    return `<div class="pricebar is-quoted">
      <button class="pb-amt" data-price="${job.id}" aria-label="Change price, now ${gbp(job.quote_amount)}"><span class="amt">${gbp(job.quote_amount)}</span><span class="pb-edit">Change</span></button>
      <div class="pb-ask"><span class="pb-label">Did they accept?</span>
        <div class="yn"><button class="btn primary" data-accept="${job.id}">${I.check}Yes</button><button class="btn" data-step="lost" data-job="${job.id}">No</button></div></div>
    </div>`;
  }
  return `<button class="btn primary price-add" data-price="${job.id}"><span class="pound-ico" aria-hidden="true">£</span>Add price</button>`;
}

// One handler for every CRM button. Returns true when it handled the click.
async function crmClick(t, e) {
  const d = t.dataset;
  if (d.price) { const j = jobById(d.price); if (j) { closeSheets(); priceSheet(j); } return true; }
  if (d.accept) { const j = jobById(d.accept); if (j) acceptQuote(j); return true; }
  if (d.priceCust) {
    // A customer with no open job: start one, then ask for the price
    const cu = customerById(d.priceCust);
    const job = await create("jobs", { customer_id: cu.id, address: cu.address || null, from_foner: cu.source === "foner_call" });
    if (job) priceSheet(job);
    return true;
  }
  if (d.step && d.job) { const j = jobById(d.job); if (j) { closeSheets(); stepSheet(d.step, j); } return true; }
  if (d.newjobCust) { addJobSheet({ customerId: d.newjobCust, callId: d.fromCall || null }); return true; }
  if (d.newJob) { addJobSheet({ callId: d.fromCall || null, customerOnly: !!d.customerOnly }); return true; }
  if (d.editJob) { const j = jobById(d.editJob); if (j) editJobSheet(j); return true; }
  if (d.editCust) { const c = customerById(d.editCust); if (c) editCustomerSheet(c); return true; }
  if (d.editCall) {
    const { data: c } = await sb.from("calls").select("*").eq("id", d.editCall).maybeSingle();
    if (c) editCallSheet(c); else toast("Couldn't open that call. Try again.");
    return true;
  }
  if (d.delJob) {
    if (!confirm("Delete this job and its bookings? This can't be undone.")) return true;
    if (await remove("jobs", d.delJob)) { state.events = state.events.filter((x) => x.job_id !== d.delJob); toast("Job deleted."); location.hash = "#/jobs"; }
    return true;
  }
  if (d.delCust) {
    if (!confirm("Delete this customer, their jobs and bookings? Their calls stay in Calls. This can't be undone.")) return true;
    if (await remove("customers", d.delCust)) { await loadCRM(true); toast("Customer deleted."); location.hash = "#/customers"; }
    return true;
  }
  if (d.newEvent) { eventSheet(null, { jobId: d.job || null, day: d.day || null }); return true; }
  if (d.evEdit) { const ev = state.events.find((x) => x.id === d.evEdit); if (ev) eventSheet(ev); return true; }
  if (d.evDel) {
    if (!confirm("Delete this booking?")) return true;
    if (await remove("events", d.evDel)) { closeSheets(); toast("Booking deleted."); route(); }
    return true;
  }
  if (d.evDone) {
    const ev = state.events.find((x) => x.id === d.evDone);
    if (ev && (await save("events", ev.id, { done: !ev.done }))) route();
    return true;
  }
  if (d.cal) {
    const tk = todayKey();
    if (d.cal === "today") state.calStart = mondayOf(tk);
    else if (d.cal.endsWith("month")) {
      const base = new Date(`${(state.calStart || tk).slice(0, 7)}-01T12:00:00Z`);
      base.setUTCMonth(base.getUTCMonth() + (d.cal.startsWith("-") ? -1 : 1));
      state.calStart = base.toISOString().slice(0, 10);
    } else state.calStart = addDays(state.calStart || mondayOf(tk), Number(d.cal));
    route();
    return true;
  }
  if (d.scroll) { e.preventDefault(); document.getElementById(d.scroll)?.scrollIntoView({ behavior: "smooth", block: "start" }); return true; }
  if (d.jfilter) { state.jobFilter = d.jfilter; route(); return true; }
  if (d.jfilterGo) { state.jobFilter = d.jfilterGo; return false; }
  if (d.period) { state.moneyPeriod = d.period; route(); return true; }
  if (d.homePeriod) { state.homePeriod = d.homePeriod; route(); return true; }
  if (d.webDays) { state.webDays = Number(d.webDays); route(); return true; }
  if (d.filterGo) { state.filter = d.filterGo; return false; }
  if (d.copyCal) {
    try { await navigator.clipboard.writeText(d.copyCal); toast("Calendar link copied. In Google Calendar choose Other calendars, then From URL."); }
    catch { toast(esc(d.copyCal)); }
    return true;
  }
  if (d.hide !== undefined && d.call) {
    const reason = d.hide || null;
    const call = state.calls.find((c) => c.id === d.call);
    const patch = reason ? { hidden_reason: reason, status: "handled", read_at: call?.read_at || new Date().toISOString() } : { hidden_reason: null };
    const { error } = await sb.from("calls").update(patch).eq("id", d.call);
    if (error) { toast(`Couldn't update: ${esc(error.message)}`); return true; }
    if (call) Object.assign(call, patch);
    webCache.clear(); // website numbers leave out hidden forms
    if (reason) {
      toast(`Hidden as ${reason === "spam" ? "spam" : webOnly() ? "a test" : "a test call"}. <button class="link" style="color:inherit" data-hide="" data-call="${d.call}">Undo</button>`, 6000);
      location.hash = "#/calls";
    } else { toast(webOnly() ? "Enquiry restored." : "Call restored."); route(); }
    return true;
  }
  if (d.delCall) {
    if (!confirm(`Delete this ${webOnly() ? "enquiry" : "call"} permanently? Its notes go too. This can't be undone.`)) return true;
    const { error } = await sb.from("calls").delete().eq("id", d.delCall);
    if (error) { toast(`Couldn't delete: ${esc(error.message)}`); return true; }
    state.calls = state.calls.filter((c) => c.id !== d.delCall);
    webCache.clear();
    toast(webOnly() ? "Enquiry deleted." : "Call deleted.");
    location.hash = "#/calls";
    return true;
  }
  if (d.unread) {
    const call = state.calls.find((c) => c.id === d.unread);
    if (call) call.read_at = null;
    await sb.from("calls").update({ read_at: null }).eq("id", d.unread);
    toast("Marked as unread.");
    location.hash = "#/calls";
    return true;
  }
  return false;
}

document.addEventListener("change", async (e) => {
  const t = e.target;
  if (t.id === "stage-sel") { const j = jobById(t.dataset.job); if (j && t.value !== j.stage) setStage(j, t.value); }
  if (t.matches?.("[data-allday]")) {
    const form = t.closest("form");
    const time = form?.querySelector('[name="t"]');
    if (time) time.disabled = t.checked;
  }
  if (t.matches?.("[data-toggle]")) {
    const box = document.getElementById(t.dataset.toggle);
    if (box) box.hidden = !t.checked;
  }
});

// ---------- router ----------
let routing = 0;
async function route() {
  const my = ++routing;
  if (location.hash === "#qa") history.replaceState(null, "", "#/qa"); // link in the nightly QA email
  const hash = location.hash || "#/";
  if (route.lastHash !== hash) document.querySelectorAll(".scrim").forEach((s) => s.remove());
  if (!hash.startsWith("#/")) return; // auth redirect fragments are handled by supabase-js
  if (state.recovery) { app.innerHTML = viewSetPassword(); return; }
  if (hash.startsWith("#/join/")) { await renderJoin(hash.split("/")[2], my); return; }
  if (state.noSignal) { app.innerHTML = viewNoSignal(); return; }
  if (state.session && state.worker) { await routeWorker(hash, my); return; }
  if (!state.session) { app.innerHTML = viewLogin(); return; }
  if (!state.clients.length) { app.innerHTML = viewNoBusiness(); return; }
  const [, page, id, action] = hash.split("/");
  if (webOnly() && ["jobs", "customers", "calendar", "money", "agent"].includes(page)) { location.replace("#/"); return; }
  let html;
  try {
    await Promise.all([loadCalls(), loadCRM()]);
    if (page === "calls" && id) html = await viewCallDetail(id);
    else if (page === "calls") html = viewCalls();
    else if (page === "jobs" && id) html = await viewJob(id);
    else if (page === "jobs") html = viewJobs();
    else if (page === "customers" && id) html = await viewCustomer(id);
    else if (page === "customers") html = viewCustomers();
    else if (page === "calendar") html = viewCalendar();
    else if (page === "money") html = viewMoney();
    else if (page === "website") html = await viewWebsite();
    else if (page === "settings") html = viewSettings();
    else if (page === "more") { history.replaceState(null, "", "#/settings"); html = viewSettings(); }
    else if (page === "payments" && invoicing()) { await loadDocs(); html = await viewPayments(); }
    else if (page === "team" && teamOn()) { await loadWorkers(); html = viewTeam(); }
    else if (page === "billing") html = viewBilling();
    else if (page === "agent") { await loadRequests(); html = viewAgent(); }
    else if (page === "account") html = viewAccount();
    else if (page === "admin") html = await viewAdmin();
    else if (page === "proclean") html = await viewProclean();
    else if (page === "ads") html = await viewAds();
    else if (page === "qa") html = await viewQA();
    else html = viewHome();
  } catch (e) {
    console.error(e);
    html = shell("home", `<div class="err-box" role="alert">Couldn't load your ${webOnly() ? "enquiries" : "calls"}. Check your connection, then <button class="link" onclick="location.reload()">reload</button>.</div>`);
  }
  if (my !== routing || !html) return;
  const keepScroll = desktop.matches ? window.scrollY : document.getElementById("main")?.scrollTop || 0;
  const sameCallsPage = desktop.matches && page === "calls" && app.querySelector(".split");
  const listScroll = sameCallsPage ? app.querySelector(".split .pane")?.scrollTop : 0;
  app.innerHTML = html;
  const q = document.getElementById("q");
  if (q && document.activeElement !== q && state.query) { /* keep value */ }
  if (sameCallsPage) { const p = app.querySelector(".split .pane"); if (p) p.scrollTop = listScroll; }
  else if (!desktop.matches) { const m = document.getElementById("main"); if (m) m.scrollTop = route.lastHash !== hash ? 0 : keepScroll; }
  else if (route.lastHash !== hash) window.scrollTo(0, 0); else window.scrollTo(0, keepScroll);
  route.lastHash = hash;
  if (page === "account") renderPushCard();
  if (page === "billing") renderBillingCard();
  if (page === "payments" && invoicing()) renderCardStatus();
  if (!page) renderWebHome();
  if (page === "calendar" || (!page && webOnly())) showWeather();
  if (CUST_VIEWS.includes(page)) store.set("foner.custview", page);
  // A "needs a price" notification opens straight on the Add price sheet
  if (page === "jobs" && id && action === "price") {
    route.lastHash = `#/jobs/${id}`;
    history.replaceState(null, "", route.lastHash);
    const j = jobById(id);
    if (j && ["new", "visit_booked", "quoted"].includes(j.stage)) priceSheet(j);
  }
}

// ---------- quotes, invoices and getting paid ----------
const pence = (p) => "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 });
const docFor = (jobId) => state.docs.find((d) => d.job_id === jobId);
const docPaid = (d) => state.docPays.filter((p) => p.doc_id === d.id).reduce((a, p) => a + p.amount - p.refunded, 0);
const docDue = (d) => Math.max(0, d.status === "accepted" ? d.deposit - docPaid(d) : d.status === "invoiced" ? d.total - docPaid(d) : 0);
const quotesFn = (action, body = {}) => billingFn("quotes", { action, client_id: state.clientId, ...body });

function docStatus(d) {
  const due = docDue(d);
  if (d.status === "sent") return d.expires_on < todayKey() ? ["Quote expired", "lost"] : ["Waiting for an answer", "quoted"];
  if (d.status === "declined") return ["They said no", "lost"];
  if (d.status === "accepted") return due ? ["Accepted, deposit due", "quoted"] : [d.deposit ? "Accepted, deposit paid" : "Accepted", "won"];
  if (d.status === "invoiced") return d.due_on < todayKey() ? ["Payment overdue", "lost"] : ["Waiting for payment", "quoted"];
  return ["Paid in full", "won"];
}

function docPanel(job) {
  if (!invoicing() || job.stage === "lost") return "";
  const d = docFor(job.id);
  const b = (kind, label, primary) => `<button class="btn ${primary ? "primary" : ""}" data-doc-send="${kind}" data-job="${job.id}">${label}</button>`;
  if (!d) {
    const won = ["won", "booked", "completed"].includes(job.stage);
    return `<section class="section"><div class="section-head"><h2>Quote and invoice</h2></div><div class="card panel-pad stack">
      <p class="muted small">${won ? "Email an invoice they can pay from their phone." : "Email a quote they can accept from their phone."}</p>
      <div class="ns-acts">${won ? b("invoice", "Write invoice", true) : b("quote", "Write quote", true)}</div></div></section>`;
  }
  const paid = docPaid(d), due = docDue(d), [label, cls] = docStatus(d);
  const won = ["won", "booked", "completed"].includes(job.stage); // they may have said yes on the phone instead
  const acts = d.status === "sent" && won ? b("invoice", "Job done, send invoice", true) : d.status === "sent" || d.status === "declined" ? b("quote", "Change and resend", false)
    : d.status === "accepted" ? b("invoice", "Job done, send invoice", !due)
    : d.status === "invoiced" ? b("invoice", "Change and resend", false) : "";
  return `<section class="section"><div class="section-head"><h2>${["invoiced", "paid"].includes(d.status) ? "Invoice" : "Quote"} ${d.number}</h2><span class="chip st-${cls}">${label}</span></div>
    <div class="card panel-pad stack">
      <dl class="doc-lines">${d.lines.map((l) => `<div><dt>${esc(l.d)}</dt><dd>${pence(l.p)}</dd></div>`).join("")}
        <div class="t"><dt>Total</dt><dd>${pence(d.total)}</dd></div>
        ${paid ? `<div><dt>Paid so far</dt><dd>${pence(paid)}</dd></div>` : ""}
        ${due ? `<div class="t"><dt>${d.status === "accepted" ? "Deposit due" : "Still to pay"}</dt><dd>${pence(due)}</dd></div>` : ""}</dl>
      <p class="muted small">Sent to ${esc(d.to_email)}${d.status === "invoiced" ? `, due ${prettyDay(d.due_on).toLowerCase()}` : ""}.</p>
      <div class="ns-acts">${acts}${due ? `<button class="btn" data-doc-paid="${d.id}" data-amount="${due}">${pence(due)} arrived by bank</button>` : ""}<button class="btn" data-doc-copy="${d.id}">Copy link</button></div>
    </div></section>`;
}

function docSheet(kind, job) {
  const cu = customerById(job.customer_id), d = docFor(job.id), invoice = kind === "invoice";
  const start = d?.lines || [{ d: cap(job.service) || "", p: job.won_amount ?? job.quote_amount ? Math.round((job.won_amount ?? job.quote_amount) * 100) : null }];
  const row = (l = {}) => `<div class="doc-row"><input class="input" name="d" aria-label="Item" maxlength="200" placeholder="What it's for" value="${esc(l.d || "")}"><input class="input" name="p" aria-label="Price in pounds" type="number" inputmode="decimal" min="0" step="0.01" placeholder="£" value="${l.p != null ? l.p / 100 : ""}"><button type="button" class="btn icon" data-doc-del aria-label="Remove item">×</button></div>`;
  const pct = d?.total ? [0, 10, 20, 50].find((x) => Math.round((d.total * x) / 100) === d.deposit) ?? 0 : 0;
  openSheet({
    title: invoice ? "Send invoice" : "Send quote",
    intro: `${esc(custName(cu))}${job.service ? `, ${esc(job.service)}` : ""}`,
    body: `<div id="doc-rows" class="stack">${start.map(row).join("")}</div>
      <button type="button" class="btn ghost small" data-doc-add style="justify-self:start">${I.plus}Add another item</button>
      <div class="doc-total"><span>Total</span><strong id="doc-total"></strong></div>
      ${invoice ? "" : `${fld("Deposit to book", `<select class="input" name="dep">${opt(0, "No deposit", pct === 0)}${opt(10, "10%", pct === 10)}${opt(20, "20%", pct === 20)}${opt(50, "50%", pct === 50)}</select>`)}
      ${fld("Note", `<textarea class="input" name="note" rows="2" maxlength="1000" placeholder="Optional">${esc(d?.note || "")}</textarea>`)}`}
      ${fld("Their email", `<input class="input" type="email" name="email" required value="${esc(d?.to_email || cu?.email || "")}" autocomplete="off">`)}
      ${client()?.texts_enabled && /^(07|447|\+447)/.test(digits(cu?.phone)) ? `<label class="check"><input type="checkbox" name="text"> Text them the link too</label>` : ""}`,
    submit: invoice ? "Send invoice" : "Send quote",
    onSubmit: async (fd) => {
      const names = fd.getAll("d"), prices = fd.getAll("p");
      const lines = names.map((x, i) => ({ d: x.trim(), p: prices[i] === "" ? null : Math.round(Number(prices[i]) * 100) })).filter((l) => l.d || l.p != null);
      try {
        const res = await quotesFn("send", { kind, job_id: job.id, lines, deposit: Number(fd.get("dep") || 0), note: invoice ? d?.note || "" : fd.get("note"), email: fd.get("email"), text: fd.get("text") === "on" });
        toast(`${invoice ? "Invoice" : "Quote"} sent.${res.text === "failed" ? " The text didn't go, but the email did." : ""}`);
      } catch (e) { toast(esc(e.message), 6000); return false; }
      await loadCRM(true).catch(() => {});
      route();
    },
  });
  const box = document.getElementById("doc-rows");
  const sum = () => { document.getElementById("doc-total").textContent = pence([...box.querySelectorAll('[name="p"]')].reduce((a, i) => a + Math.round((Number(i.value) || 0) * 100), 0)); };
  box.addEventListener("input", sum);
  box.closest("form").addEventListener("click", (e) => {
    if (e.target.closest("[data-doc-add]")) { box.insertAdjacentHTML("beforeend", row()); box.lastElementChild.querySelector("input").focus(); }
    if (e.target.closest("[data-doc-del]")) { if (box.children.length > 1) e.target.closest(".doc-row").remove(); sum(); }
  });
  sum();
}

async function viewPayments() {
  const { data: s, error } = await sb.from("payment_settings").select("*").eq("client_id", state.clientId).maybeSingle();
  if (error) throw error;
  const owed = state.docs.filter((d) => docDue(d) > 0);
  const total = owed.reduce((a, d) => a + docDue(d), 0);
  return shell("payments", `<h1 style="margin-bottom:14px">Getting paid</h1>
    <div class="section-head"><h2>Owed to you</h2><strong>${pence(total)}</strong></div>
    <div class="card">${owed.map((d) => `<a class="morelink owed" href="#/jobs/${d.job_id}"><span><strong>${esc(d.to_name || d.to_email)}</strong><span class="muted small">${docStatus(d)[0]}</span></span><strong>${pence(docDue(d))}</strong></a>`).join("") || '<div class="empty"><p>Nobody owes you anything right now.</p></div>'}</div>
    <section class="section"><div class="section-head"><h2>Card payments</h2></div>
      <div class="card panel-pad stack" id="card-status"><p class="muted small">Checking…</p></div></section>
    <section class="section"><div class="section-head"><h2>Bank details</h2></div>
      <form class="card panel-pad stack" id="bank-form">
        <p class="muted small">Shown to customers who'd rather pay by bank transfer.</p>
        ${fld("Account name", `<input class="input" name="bank_name" maxlength="80" autocomplete="off" value="${esc(s?.bank_name || "")}">`)}
        <div class="two">${fld("Sort code", `<input class="input" name="sort_code" inputmode="numeric" maxlength="8" autocomplete="off" value="${esc(s?.sort_code?.replace(/(..)(..)(..)/, "$1-$2-$3") || "")}">`)}
        ${fld("Account number", `<input class="input" name="account_number" inputmode="numeric" maxlength="8" autocomplete="off" value="${esc(s?.account_number || "")}">`)}</div>
        <div><button class="btn" type="submit">Save bank details</button></div>
      </form></section>`);
}

async function renderCardStatus() {
  const box = document.getElementById("card-status");
  if (!box) return;
  try {
    const s = await quotesFn("connect_status");
    if (s.off) { box.innerHTML = `<p class="muted small">Card payments aren't switched on yet. Customers can pay by bank transfer.</p>`; return; }
    box.innerHTML = s.ready
      ? `<p><strong>Card payments are on.</strong></p><p class="muted small">Money goes straight into your own Stripe account. <a href="https://dashboard.stripe.com" target="_blank" rel="noopener">Open Stripe</a></p>`
      : `<p>${s.started ? "Stripe still needs a few details from you." : "Let customers pay by card. This is optional."}</p>
        <p class="muted small">Money goes straight into your own Stripe account, and Stripe takes its card fee from each payment.</p>
        <div><button class="btn primary" data-connect>${s.started ? "Finish Stripe set-up" : "Set up card payments"}</button></div>`;
  } catch (e) { box.innerHTML = `<p class="muted small">${esc(e.message)}</p>`; }
}

async function docClick(t) {
  const d = t.dataset;
  if (d.docSend) { const j = jobById(d.job); if (j) docSheet(d.docSend, j); return true; }
  if (d.docCopy) {
    const doc = state.docs.find((x) => x.id === d.docCopy);
    try { await navigator.clipboard.writeText(new URL(`quote.html#${doc.token}`, location.href).href); toast("Link copied."); } catch { toast("Couldn't copy the link."); }
    return true;
  }
  if (d.docPaid) {
    t.disabled = true;
    try { await quotesFn("mark_paid", { doc_id: d.docPaid, amount: Number(d.amount) }); toast("Marked as paid."); } catch (e) { toast(esc(e.message), 6000); }
    route();
    return true;
  }
  if ("connect" in d) {
    t.disabled = true;
    try { location.href = (await quotesFn("connect")).url; } catch (e) { toast(esc(e.message), 6000); t.disabled = false; }
    return true;
  }
  return false;
}

// ---------- workers: the owner's side ----------
const teamFn = (action, body = {}) => billingFn("team", { action, client_id: state.clientId, ...body });
const workerById = (id) => (id && state.workers.find((w) => w.id === id)) || null;
const activeWorkers = () => state.workers.filter((w) => w.active);
const whoShown = (e) => !activeWorkers().length || state.calWho === "all" || (state.calWho === "me" ? !e.worker_id : !workerById(state.calWho)?.active || e.worker_id === state.calWho);
function whoFilter() {
  if (!activeWorkers().length) return "";
  if (state.calWho !== "me" && !workerById(state.calWho)?.active) state.calWho = "all";
  return `<div class="filters who" role="group" aria-label="Whose bookings">${[["all", "Everyone"], ["me", "Me"], ...activeWorkers().map((w) => [w.id, firstName(w.name)])]
    .map(([k, l]) => `<button data-who="${k}" aria-pressed="${k === state.calWho}">${esc(l)}</button>`).join("")}</div>`;
}
function whoField(sel = null) {
  const list = state.workers.filter((w) => w.active || w.id === sel);
  if (!list.length) return "";
  return fld("Who's doing it", `<select class="input" name="who"><option value="">Me</option>${list.map((w) => opt(w.id, w.name, w.id === sel)).join("")}</select>`,
    "A worker sees the title, notes, address and the customer's name and number, but no prices. Call-backs stay with you.");
}
const whoRow = (fd) => (fd.has("who") ? { worker_id: fd.get("who") || null } : {});
function workerLine(e) {
  const w = workerById(e.worker_id);
  if (!w) return "";
  return `<p class="ev-worker">${I.account}<span>${esc(w.name)}${e.worker_note ? `: “${esc(e.worker_note)}”` : ""}</span></p>`;
}
function viewTeam() {
  const row = (w) => {
    const ran = !w.joined_at && new Date(w.invite_expires_at) < new Date();
    return `<div class="setting"><div class="row"><div><strong>${esc(w.name)}</strong><p class="muted small">${esc(w.email)}</p></div>
        <span class="chip ${w.joined_at ? "st-won" : "st-new"}">${w.joined_at ? "Can sign in" : ran ? "Invite ran out" : "Invited"}</span></div>
      <div class="jp-acts"><button class="btn small" data-team-resend="${w.id}">${w.joined_at ? "Send a new password link" : "Send invite again"}</button><button class="btn small ghost" data-team-remove="${w.id}">Remove</button></div></div>`;
  };
  return shell("team", `<div class="page-head"><h1>Workers</h1><button class="btn primary small" data-team-add>${I.plus}Add</button></div>
    <p class="muted" style="margin-bottom:14px">Each worker gets their own login and sees only the bookings you give them. They never see prices, calls or your other customers.</p>
    <div class="card">${activeWorkers().map(row).join("") || '<div class="empty"><h3>No workers yet</h3><p>Add someone, then choose them under “Who\'s doing it” on any booking.</p></div>'}</div>`);
}
async function teamClick(t) {
  const d = t.dataset;
  if (d.who) { state.calWho = d.who; route(); return true; }
  if ("teamAdd" in d) {
    openSheet({
      title: "Add a worker", intro: "We'll email them a link to choose a password.",
      body: `${fld("Name", `<input class="input" name="name" maxlength="60" autocomplete="off" required>`)}${fld("Their email", `<input class="input" type="email" name="email" autocomplete="off" required>`)}`,
      submit: "Send invite",
      onSubmit: async (fd) => {
        try { await teamFn("add", { name: fd.get("name"), email: fd.get("email") }); toast("Invite sent."); } catch (e) { toast(esc(e.message), 6000); return false; }
        route();
      },
    });
    return true;
  }
  if (d.teamResend || d.teamRemove) {
    const w = workerById(d.teamResend || d.teamRemove);
    if (!w) return true;
    if (d.teamRemove && !confirm(`Remove ${w.name}? They won't be able to sign in, and their unfinished bookings come back to you.`)) return true;
    t.disabled = true;
    try {
      await teamFn(d.teamRemove ? "remove" : "resend", { worker_id: w.id });
      toast(d.teamRemove ? `${esc(w.name)} removed.` : `Email sent to ${esc(w.email)}.`);
      if (d.teamRemove) await loadCRM(true);
    } catch (e) { toast(esc(e.message), 6000); }
    route();
    return true;
  }
  if (d.wDone) {
    t.disabled = true;
    const { error } = await sb.rpc("worker_update", { p_event: d.wDone, p_done: d.on !== "1" });
    if (error) toast(esc(error.message));
    route();
    return true;
  }
  if (d.wNote) {
    const ev = state.events.find((e) => e.id === d.wNote);
    if (!ev) return true;
    openSheet({
      title: "Note for the office", intro: "Only the business sees this, not the customer.",
      body: `<label class="sr-only" for="wn">Note</label><textarea id="wn" name="note" maxlength="1000" rows="4">${esc(ev.worker_note || "")}</textarea>`,
      submit: "Save note",
      onSubmit: async (fd) => {
        const { error } = await sb.rpc("worker_update", { p_event: ev.id, p_note: String(fd.get("note")) });
        if (error) { toast(esc(error.message), 6000); return false; }
        toast("Note saved."); route();
      },
    });
    return true;
  }
  return false;
}

// ---------- workers: what a worker sees ----------
// They have no access to any table. worker_diary() returns only their own bookings, without prices.
async function renderJoin(token, my) {
  const frame = (inner) => `<div class="login"><div class="login-inner"><img src="icons/logo-dark.png" alt="foner" width="155" height="40">${inner}</div></div>`;
  let html;
  try {
    const inv = await billingFn("team", { action: "invite", token });
    html = frame(`<div><h1>Choose a password</h1><p style="margin-top:8px">You'll use it with ${esc(inv.email)} to see your jobs for ${esc(inv.business)}.</p></div>
      <form id="join-form" data-token="${esc(token)}"><input type="email" autocomplete="username" value="${esc(inv.email)}" hidden>
      <label>New password<input class="input" type="password" name="pw" minlength="8" maxlength="72" autocomplete="new-password" required></label>
      <button class="btn primary" type="submit">Save and see my jobs</button></form>`);
  } catch (e) { html = frame(`<div role="alert"><h1>Can't open this invite</h1><p style="margin-top:8px">${esc(e.message)}</p></div><a class="btn primary" href="#/">Go to sign in</a>`); }
  if (my === routing) app.innerHTML = html;
}
function workerShell(active, inner) {
  const link = (k, href, label, icon) => `<a href="${href}" ${k === active ? 'aria-current="page"' : ""}>${icon}<span>${label}</span></a>`;
  const links = link("diary", "#/", "My jobs", I.calendar) + link("account", "#/account", "Account", I.gear);
  return `<div class="shell"><header class="topbar">
    <a href="#/" aria-label="foner home"><img class="logo logo-light" src="icons/logo-light.png" alt="foner" width="93" height="24"><img class="logo logo-dark" src="icons/logo-dark.png" alt="foner" width="93" height="24"></a>
    <span class="biz">${esc(state.worker.business)}</span></header>
    <nav class="rail" aria-label="Main">${links}</nav><main id="main"><div class="page">${inner}</div></main><nav class="tabs two-tabs" aria-label="Main">${links}</nav></div>`;
}
function workerCard(e) {
  const what = e.title || cap(e.service) || EVENT_KIND[e.kind];
  return `<article class="card evcard ev-${e.kind} ${e.done ? "is-done" : ""}">
    <div class="ev-time"><span>${eventTime(e)}</span></div>
    <div class="ev-body">
      <div class="ev-open"><span class="chip ek-${e.kind}">${EVENT_KIND[e.kind]}</span><span class="name">${esc(e.customer || what)}</span>
        ${e.customer ? `<span class="what wrap">${esc(what)}</span>` : ""}${e.address ? `<span class="what wrap">${esc(e.address)}</span>` : ""}</div>
      ${e.notes ? `<p class="ev-notes">${esc(e.notes)}</p>` : ""}
      ${e.worker_note ? `<p class="ev-worker"><span>Your note: “${esc(e.worker_note)}”</span></p>` : ""}
      <div class="ev-acts">
        ${e.phone ? `<a class="btn small" href="tel:${digits(e.phone)}">${I.phone}Call</a>` : ""}
        ${e.address ? `<a class="btn small" href="${mapLink(e.address)}" target="_blank" rel="noopener">${I.map}Directions</a>` : ""}
        <button class="btn small ghost" data-w-note="${e.id}">${e.worker_note ? "Edit note" : "Add note"}</button>
        <button class="btn small ${e.done ? "done" : ""}" data-w-done="${e.id}" data-on="${e.done ? 1 : 0}" aria-pressed="${e.done}">${I.check}${e.done ? "Done" : "Mark done"}</button>
      </div>
    </div></article>`;
}
async function routeWorker(hash, my) {
  let html;
  if (hash.startsWith("#/account")) {
    html = workerShell("account", `<h1 style="margin-bottom:14px">Account</h1>
      <div class="card"><div class="setting"><span class="k">Signed in as</span><p class="v">${esc(state.worker.name)}, ${esc(state.email)}</p></div></div>
      <section class="section"><div class="section-head"><h2>Change password</h2></div>
        <form class="card panel-pad stack" id="pw-form"><label class="field" for="pw1">New password <span class="hint">At least 8 characters.</span></label>
        <input id="pw1" class="input" type="password" name="pw" minlength="8" autocomplete="new-password" required><div><button class="btn" type="submit">Update password</button></div></form></section>
      <section class="section"><button class="btn" id="signout">Sign out</button></section>${wxCredit()}`);
  } else {
    if (!state.calStart) state.calStart = mondayOf(todayKey());
    const days = Array.from({ length: 7 }, (_, i) => addDays(state.calStart, i));
    const { data, error } = await sb.rpc("worker_diary", { p_from: days[0], p_to: days[6] });
    if (my !== routing) return;
    if (error?.code === "42501") { // removed since they signed in
      state.worker = null; state.events = []; app.innerHTML = viewNoBusiness(); return;
    }
    if (error) html = workerShell("diary", `<div class="err-box" role="alert">Couldn't load your jobs. Check your connection. <button class="link" data-retry="1">Try again</button></div>`);
    else {
      state.events = data;
      const byDay = {};
      for (const e of data) for (const d of eventDays(e)) (byDay[d] ||= []).push(e);
      html = workerShell("diary", `<h1 style="margin-bottom:14px">${esc(firstName(state.worker.name))}'s jobs</h1>${weekBar(weekStrip(days, byDay))}
        <div class="agenda">${days.map((k) => `<div class="aday" id="d-${k}"><div class="aday-head"><h3>${prettyDay(k)}</h3>${wxSlot(k)}</div>
          ${byDay[k] ? `<div class="list">${byDay[k].map(workerCard).join("")}</div>` : '<p class="free">Nothing booked</p>'}</div>`).join("")}</div>
        <p class="muted small" id="wx-note" style="margin-top:14px"></p>`);
    }
  }
  if (my !== routing) return;
  const main = document.getElementById("main"), same = route.lastHash === hash, y = desktop.matches ? window.scrollY : main?.scrollTop || 0;
  app.innerHTML = html;
  if (desktop.matches) window.scrollTo(0, same ? y : 0); else document.getElementById("main").scrollTop = same ? y : 0;
  route.lastHash = hash;
  showWeather();
}

// ---------- billing (Stripe) ----------
// Money lives in Stripe. The portal reads a copy of the status (the `billing` table, kept up to date by
// the stripe-webhook function) and sends people to Stripe's own pages to pay or manage their plan.
const ALERT_LABEL = { payment_failed: "Payment failed", dispute: "Dispute", refund: "Refund", fraud_warning: "Fraud warning", unknown_customer: "Unknown customer" };
const fullDate = (t) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
let billingPolls = 0;
let billingJustPaid = false; // set when we come back from Stripe Checkout, cleared once the plan shows as active
const GREEN_TICK = `<span aria-hidden="true" style="display:inline-flex;align-items:center;justify-content:center;width:1.3em;height:1.3em;border-radius:50%;background:#16a34a;color:#fff;font-weight:700;font-size:.9em;margin-right:.45em;vertical-align:middle">&#10003;</span>`;

// Calls a billing function and returns its JSON, or throws an Error carrying the function's own message.
async function billingFn(name, body) {
  const { data, error } = await sb.functions.invoke(name, { body });
  if (error) {
    let msg = "";
    try { msg = (await error.context?.json?.())?.error || ""; } catch { /* no body */ }
    throw new Error(msg || "Something went wrong. Try again in a minute.");
  }
  return data;
}

// Billing is live for all customers. Set to true to show it to foner admins only (e.g. while testing a new Stripe setup).
const BILLING_ADMINS_ONLY = false;
const billingVisible = () => !BILLING_ADMINS_ONLY || state.isAdmin;

async function renderBillingCard() {
  const box = document.getElementById("billing-card");
  if (!box || !billingVisible()) return;
  const c = client();
  const { data: b, error } = await sb.from("billing").select("*").eq("client_id", state.clientId).maybeSingle();
  // Billing isn't switched on yet: don't show customers an empty section.
  if (error) { box.closest("section")?.remove(); return; }

  // Coming back from Stripe Checkout
  const back = new URLSearchParams(location.search).get("billing");
  if (back) {
    history.replaceState(null, "", location.pathname + location.hash);
    if (back === "success") { billingPolls = 10; billingJustPaid = true; toast("Thanks. Your plan is being set up."); }
    else toast("No payment was taken.");
  }

  const status = b?.status || "none";
  const live = ["active", "trialing"].includes(status);
  const every = b?.billing_interval === "year" ? "Yearly" : "Monthly";
  let html;
  if (live) {
    const celebrate = billingJustPaid;
    const trialing = status === "trialing";
    if (celebrate) { billingJustPaid = false; toast(`${GREEN_TICK}<strong>${trialing ? "Card saved" : "Your account is active"}</strong>`, 6000); }
    const amount = c?.price_lookup_key ? `£${Number(c.monthly_price || 0)}` : b.billing_interval === "year" ? "£490" : "£49";
    const when = b.current_period_end ? fullDate(b.current_period_end) : "the day it ends";
    html = (trialing
      ? `<p>${celebrate ? GREEN_TICK : ""}<strong>Card saved.</strong> Your free month carries on. ${b.cancel_at_period_end ? "You've cancelled, so nothing will be taken." : `Your first payment of ${amount} is on ${when}.`}</p>
      <p class="small muted">${b.cancel_at_period_end ? "" : "Cancel any time before then and nothing is taken."}</p>`
      : `<p>${celebrate ? GREEN_TICK : ""}<strong>Your plan is active.</strong> ${webOnly() ? `${amount} ${b.billing_interval === "year" ? "a year" : "a month"}` : `${every} plan, ${c?.plan_minutes || 60} call minutes a month`}.</p>
      <p class="small muted">${b.current_period_end ? (b.cancel_at_period_end ? `It ends on ${fullDate(b.current_period_end)}.` : `Next payment on ${fullDate(b.current_period_end)}.`) : ""}</p>`)
      + `<div><button class="btn" id="bill-manage">Manage billing</button></div>`;
  } else if (["past_due", "unpaid"].includes(status)) {
    html = `<p><strong>Your last payment didn't go through.</strong> Update your card and we'll try again.</p>
      <div><button class="btn primary" id="bill-manage">Update payment details</button></div>`;
  } else if (billingPolls > 0) {
    // Just paid: the confirmation from Stripe usually lands within a few seconds.
    html = `<p class="muted">Confirming your payment…</p>`;
    billingPolls -= 1;
    setTimeout(renderBillingCard, 3000);
  } else if (c?.plan_name === "Demo") {
    html = "<p>This is a demo account. There is nothing to pay.</p>";
  } else {
    const end = c?.trial_ends_at;
    const inFree = end && new Date(end + "T23:59:59") >= new Date();
    const own = !!c?.price_lookup_key;
    const price = own ? `£${Number(c.monthly_price || 0)}` : "£49";
    const trialLine = inFree ? (own ? `<strong>Your plan starts after ${fullDate(end)}.</strong> ${esc(c?.plan_name || "Your plan")}, ${price} a month.` : `<strong>Keep foner after your free month.</strong> Your free month runs until ${fullDate(end)}.`)
      : end ? (own ? "" : "Your free month has ended.") : "";
    html = `${trialLine ? `<p>${trialLine}</p>` : ""}
      <p class="small muted">${inFree ? `Add your card now and nothing is taken until ${fullDate(end)}. Do nothing and foner simply stops.` : webOnly() && own ? `Your first ${price} is taken when you add your card, then ${price} every month. Cancel any time.` : "Pay when you're ready. Cancel any time."}</p>
      <div class="row" style="justify-content:flex-start;flex-wrap:wrap">
        <button class="btn primary" id="bill-month">${inFree ? `Add card, ${price} a month` : `Pay monthly, ${price}`}</button>
        ${own ? "" : `<button class="btn" id="bill-year">${inFree ? "Add card, £490 a year" : "Pay yearly, £490"} <span class="small muted">(2 months free)</span></button>`}
      </div>`;
    // Emailed link (?pay=month or ?pay=year): go straight to Stripe once, so a refresh can't loop.
    const want = new URLSearchParams(location.search).get("pay");
    if (want === "month" || want === "year") {
      history.replaceState(null, "", location.pathname + location.hash);
      const now = document.getElementById("billing-card");
      if (now) now.innerHTML = html;
      document.getElementById(`bill-${want}`)?.click();
      return;
    }
  }

  if (state.isAdmin) {
    html += `<hr style="border:0;border-top:1px solid var(--line, #e5e7eb);width:100%;margin:4px 0">
      <p class="small muted"><strong>foner admin</strong> · ${esc(c?.business_name || "")}</p>
      <div class="row" style="justify-content:flex-start;flex-wrap:wrap">
        <button class="btn small" id="bill-copy-month">Copy payment link (monthly)</button>
        ${c?.price_lookup_key ? "" : `<button class="btn small" id="bill-copy-year">Copy payment link (yearly)</button>`}
        ${webOnly() ? "" : `<button class="btn small" id="bill-topup">Add 30-minute top-up</button>`}
      </div>
      <p class="small muted">Payment links expire after 24 hours. In emails, link to app.foner.uk and the customer taps Pay there for a fresh one.</p>`;
  }
  const now = document.getElementById("billing-card");
  if (now) now.innerHTML = html;
}

async function billingClick(t) {
  const id = t.id || "";
  if (!id.startsWith("bill-")) return false;
  t.disabled = true;
  try {
    if (id === "bill-month" || id === "bill-year") {
      const { url } = await billingFn("stripe-checkout", { interval: id === "bill-year" ? "year" : "month", client_id: state.clientId });
      location.href = url; // off to Stripe; the button stays disabled
      return true;
    }
    if (id === "bill-manage") {
      const { url } = await billingFn("stripe-portal", { client_id: state.clientId });
      location.href = url;
      return true;
    }
    if (id === "bill-copy-month" || id === "bill-copy-year") {
      const { url } = await billingFn("stripe-checkout", { interval: id === "bill-copy-year" ? "year" : "month", client_id: state.clientId });
      try { await navigator.clipboard.writeText(url); toast("Payment link copied. It works for 24 hours."); } catch { prompt("Copy this payment link (works for 24 hours):", url); }
    } else if (id === "bill-topup") {
      if (confirm(`Add a 30-minute top-up (£10) for ${client()?.business_name}?`)) {
        const r = await billingFn("stripe-invoice-item", { client_id: state.clientId, packs: 1, request_id: crypto.randomUUID() });
        toast(`${r.timing}.`);
      }
    }
  } catch (e) {
    toast(e.message);
  }
  t.disabled = false;
  return true;
}

// ---------- push notifications ----------
const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isInstalled = () => window.navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;

async function pushCurrent() {
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}
function pushSave(sub) {
  const { endpoint, keys } = sub.toJSON();
  return sb.rpc("push_subscribe", { p_client: state.clientId, p_endpoint: endpoint, p_p256dh: keys.p256dh, p_auth: keys.auth, p_ua: navigator.userAgent });
}
function b64urlBytes(s) {
  const raw = atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "="));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
async function pushOn() {
  try {
    // Has to be the first thing after the tap, or iPhones ignore it
    const perm = await Notification.requestPermission();
    if (perm !== "granted") return;
    await navigator.serviceWorker.register("sw.js");
    const reg = await navigator.serviceWorker.ready;
    const { data, error } = await sb.functions.invoke("push", { body: { action: "key" } });
    if (error || !data?.key) throw error || new Error("no key");
    const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlBytes(data.key) });
    const { error: saveError } = await pushSave(sub);
    if (saveError) throw saveError;
    toast("Notifications are on for this phone.");
  } catch (e) {
    console.error(e);
    toast("Couldn't turn notifications on. Check your connection and try again.");
  }
}
async function pushOff() {
  const sub = await pushCurrent();
  if (!sub) return;
  await sb.rpc("push_unsubscribe", { p_endpoint: sub.endpoint });
  await sub.unsubscribe();
}
async function pushTest() {
  const { data, error } = await sb.functions.invoke("push", { body: { action: "test" } });
  toast(!error && data?.ok ? "Test sent. It should appear in a few seconds." : "The test didn't send. Turn notifications off and on again.");
}
async function renderPushCard() {
  const box = document.getElementById("push-card");
  if (!box) return;
  const what = `<ul class="small" style="margin:0;padding-left:18px"><li>New calls, as soon as they finish</li><li>Jobs that still need a price, at 6pm</li><li>Quotes to chase, at 8am on the day</li></ul>`;
  let html;
  if (!pushSupported()) {
    html = isIOS() && !isInstalled()
      ? `<p>Notifications only work once foner is on your Home Screen. Follow the steps below, open foner from its new icon, then come back here.</p>`
      : `<p>This browser can't show notifications. On an iPhone, you'll need iOS 16.4 or later.</p>`;
  } else if (Notification.permission === "denied") {
    html = `<p>Notifications are blocked for foner on this phone. Allow them in your phone's Settings, then come back here.</p>`;
  } else {
    const on = Notification.permission === "granted" && !!(await pushCurrent().catch(() => null));
    html = on
      ? `<p><strong>On for this phone.</strong> You'll get:</p>${what}<div class="row" style="justify-content:flex-start;flex-wrap:wrap"><button class="btn small" id="push-test">Send a test</button><button class="btn small ghost" id="push-off">Turn off</button></div>`
      : `<p>Get a notification for:</p>${what}<div><button class="btn primary" id="push-on">Turn on notifications</button></div>`;
  }
  // The screen may have moved on while checking
  const now = document.getElementById("push-card");
  if (now) now.innerHTML = html;
}
// Keeps this device's details current, in case the phone has renewed them
async function pushResync() {
  if (!pushSupported() || Notification.permission !== "granted") return;
  if (!state.clients.find((x) => x.id === state.clientId)?.push_enabled) return;
  const sub = await pushCurrent();
  if (sub) await pushSave(sub);
}
// Tapping a notification while foner is already open
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (typeof e.data?.pushUrl === "string" && e.data.pushUrl.startsWith("#/")) location.hash = e.data.pushUrl;
  });
}

// ---------- events ----------
document.addEventListener("click", async (e) => {
  const t = e.target.closest("button, a");
  if (!t) return;
  if (t.dataset.retry) {
    t.disabled = true; t.textContent = "Trying…";
    if (state.noSignal) await retryStart(); else await route();
    return;
  }
  if (wxClick(t)) return;
  if (await crmClick(t, e)) return;
  if (await docClick(t)) return;
  if (await teamClick(t)) return;
  if (state.isAdmin && (await adsClick(t))) return;
  if (state.isAdmin && (await qaClick(t))) return;
  if (await billingClick(t)) return;
  if (t.dataset.alertResolve) {
    const { error } = await sb.from("billing_alerts").update({ resolved_at: new Date().toISOString() }).eq("id", t.dataset.alertResolve);
    if (error) toast("Couldn't update that. Try again."); else route();
    return;
  }
  if (t.dataset.done) { e.preventDefault(); setHandled(t.dataset.done, true); return; }
  if (t.dataset.undone) { setHandled(t.dataset.undone, false); return; }
  if (t.dataset.undo) { setHandled(t.dataset.undo, false); return; }
  if (t.dataset.filter) { state.filter = t.dataset.filter; rerenderList(); return; }
  if (t.dataset.copy) {
    try { await navigator.clipboard.writeText(t.dataset.copy); toast("Number copied."); } catch { toast(t.dataset.copy); }
    return;
  }
  if (t.dataset.voicePlay) { playVoice(t.dataset.voicePlay, t); return; }
  if (t.dataset.voicePick) { await pickVoice(t.dataset.voicePick, t); return; }
  if (t.dataset.greetingEdit) { editGreeting(); return; }
  if (t.dataset.example) { const ta = document.getElementById("beh"); ta.value = t.dataset.example; ta.focus(); return; }
  if (t.dataset.audio) { playAudio(t.dataset.audio, t); return; }
  if (t.dataset.change) {
    const k = t.dataset.change;
    const c = client();
    const current = k === "notifications" ? c?.notification_email : c?.details?.[k];
    openSheet({
      title: `Change: ${sectionLabel(k).toLowerCase()}`,
      intro: "Tell us what it should say instead. foner updates your receptionist and marks this as done.",
      body: `<label class="field" for="chg">What should it be?</label><textarea id="chg" name="message" required maxlength="4000">${esc(current || "")}</textarea>`,
      submit: "Send change",
      onSubmit: (fd) => sendRequest({ kind: "business_details", section: k, message: String(fd.get("message")).trim() }).then((ok) => { if (ok && location.hash.startsWith("#/agent")) route(); return ok; }),
    });
    return;
  }
  if (t.dataset.suggestCall) {
    const rn = client()?.details?.receptionist_name || "the receptionist";
    openSheet({
      title: "Suggest a change",
      intro: `What should ${esc(rn)} have done differently on this call? foner reviews it and updates how calls are handled.`,
      body: `<label class="sr-only" for="sg">Your suggestion</label><textarea id="sg" name="message" required maxlength="4000" placeholder="For example: it should have asked for the postcode before the name."></textarea>`,
      submit: "Send suggestion",
      onSubmit: (fd) => sendRequest({ kind: "agent_behaviour", message: String(fd.get("message")).trim(), call_id: t.dataset.suggestCall }),
    });
    return;
  }
  if (t.id === "push-on") { t.disabled = true; await pushOn(); renderPushCard(); return; }
  if (t.id === "push-off") { t.disabled = true; await pushOff(); renderPushCard(); return; }
  if (t.id === "push-test") { t.disabled = true; await pushTest(); t.disabled = false; return; }
  if (t.id === "signout") { await pushOff().catch(() => {}); await sb.auth.signOut(); return; }
  if (t.id === "proclean-open") {
    const pick = document.getElementById("biz");
    if (pick) { location.hash = "#/"; pick.value = PROCLEAN_ID; pick.dispatchEvent(new Event("change", { bubbles: true })); }
  }
  if (t.id === "proclean-import") {
    t.disabled = true;
    const out = document.getElementById("proclean-out");
    out.textContent = "Fetching. This can take a minute.";
    const { data, error } = await sb.functions.invoke("import-calls", { body: { client_id: PROCLEAN_ID, days: 30 } });
    t.disabled = false;
    if (error) { out.textContent = "That didn't work. Try again in a minute."; return; }
    const r = Object.values(data.report || {})[0];
    if (r?.imported) route(); else out.textContent = "Nothing new to fetch.";
    return;
  }
  if (t.id === "import") {
    t.disabled = true;
    const out = document.getElementById("import-out");
    out.textContent = "Importing. This can take a minute.";
    const { data, error } = await sb.functions.invoke("import-calls", { body: { client_id: state.clientId, days: 30 } });
    t.disabled = false;
    if (error) { out.textContent = "Import failed. Check the ELEVENLABS_API_KEY secret is set in Supabase."; return; }
    out.textContent = Object.entries(data.report || {}).map(([b, r]) => `${b}: ${r.imported} new of ${r.found} found`).join(". ") || "Nothing to import.";
    await Promise.all([loadCalls(true), loadCRM(true)]);
  }
});

document.addEventListener("change", async (e) => {
  if (e.target.id === "biz") {
    state.clientId = e.target.value;
    store.set("foner.client", state.clientId);
    state.callsFor = null; state.requestsFor = null; state.crmFor = null;
    subscribe();
    const m = location.hash.match(/^#\/(calls|jobs|customers)\/.+/);
    if (m) location.hash = `#/${m[1]}`; else route();
  }
});

document.addEventListener("input", (e) => {
  if (e.target.id === "q") { state.query = e.target.value; rerenderList(); }
  if (e.target.id === "jq") { state.jobQuery = e.target.value; swapList("job-list", jobsListInner()); }
  if (e.target.id === "cq") { state.custQuery = e.target.value; swapList("cust-list", customersListInner()); }
});

function rerenderList() {
  const box = document.getElementById("call-list");
  if (!box) return route();
  const holder = box.parentElement;
  const current = (location.hash.split("/")[2]) || null;
  const tmp = document.createElement("div");
  tmp.innerHTML = callsListHtml(current);
  holder.querySelector(".filters").replaceWith(tmp.querySelector(".filters"));
  box.replaceWith(tmp.querySelector("#call-list"));
}

document.addEventListener("submit", async (e) => {
  const f = e.target;
  if (f.id === "login-form") {
    e.preventDefault();
    const fd = new FormData(f);
    const btn = f.querySelector("button"); btn.disabled = true; btn.textContent = "Signing in";
    const { error } = await sb.auth.signInWithPassword({ email: String(fd.get("email")).trim(), password: String(fd.get("password")) });
    if (error) app.innerHTML = viewLogin(error.message.includes("Invalid") ? "That email and password don't match. Check both and try again." : error.message);
    return;
  }
  if (f.id === "setpw-form" || f.id === "pw-form") {
    e.preventDefault();
    const pw = String(new FormData(f).get("pw"));
    const { error } = await sb.auth.updateUser({ password: pw });
    if (error) { toast(error.message); return; }
    toast("Password updated.");
    sb.rpc("mark_password_changed").then(() => {});
    if (state.recovery) { state.recovery = false; history.replaceState(null, "", "#/"); route(); }
    f.reset();
    return;
  }
  if (f.id === "join-form") {
    e.preventDefault();
    const btn = f.querySelector("button"); btn.disabled = true;
    const password = String(new FormData(f).get("pw"));
    try {
      const { email } = await billingFn("team", { action: "join", token: f.dataset.token, password });
      history.replaceState(null, "", "#/");
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) app.innerHTML = viewLogin("Your password is saved. Sign in with it now.");
    } catch (err) { toast(esc(err.message), 6000); btn.disabled = false; }
    return;
  }
  if (f.id === "bank-form") {
    e.preventDefault();
    const btn = f.querySelector("button"); btn.disabled = true;
    try { await quotesFn("save_bank", Object.fromEntries(new FormData(f))); toast("Bank details saved."); } catch (err) { toast(esc(err.message), 6000); }
    btn.disabled = false;
    return;
  }
  if (f.dataset.note) {
    e.preventDefault();
    const body = String(new FormData(f).get("body")).trim();
    if (!body) return;
    const call = state.calls.find((c) => c.id === f.dataset.note);
    const { error } = await sb.from("call_notes").insert({ call_id: f.dataset.note, client_id: call?.client_id || state.clientId, author_email: state.email, body });
    if (error) { toast("Couldn't save the note. Try again."); return; }
    toast("Note saved.");
    route();
    return;
  }
  if (f.id === "behaviour-form") {
    e.preventDefault();
    const message = String(new FormData(f).get("message")).trim();
    if (!message) return;
    if (await sendRequest({ kind: "agent_behaviour", message })) route();
    return;
  }
  if (f.dataset.qaFix) {
    e.preventDefault();
    const decision = e.submitter?.value;
    const reason = String(new FormData(f).get("reason") || "").trim();
    if (!decision) return;
    if (reason.length < 3) { toast("Say why first: the agents learn from it."); f.querySelector("textarea")?.focus(); return; }
    f.querySelectorAll("button").forEach((b) => (b.disabled = true));
    const { error } = await sb.rpc("qa_decide", { p_fix: f.dataset.qaFix, p_decision: decision, p_reason: reason });
    if (error) { toast(`Couldn't save: ${esc(error.message)}`); f.querySelectorAll("button").forEach((b) => (b.disabled = false)); return; }
    if (decision === "approved") { toast("Approved. Testing it now…"); await qaApply(f.dataset.qaFix); }
    else { toast("Rejected. It won't be suggested again."); route(); }
    return;
  }
  if (f.dataset.req) {
    e.preventDefault();
    const fd = new FormData(f);
    const { error } = await sb.from("change_requests").update({ status: fd.get("status"), admin_reply: String(fd.get("reply") || "").trim() || null }).eq("id", f.dataset.req);
    toast(error ? `Couldn't save: ${esc(error.message)}` : "Request updated.");
    if (!error) { state.requestsFor = null; route(); }
  }
});

async function playAudio(id, btn) {
  const box = document.getElementById("audio-box");
  btn.disabled = true; btn.lastChild.textContent = "Loading recording";
  try {
    const { data: { session } } = await sb.auth.getSession();
    const r = await fetch(`${SUPABASE_URL}/functions/v1/call-audio?id=${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${session.access_token}`, apikey: SUPABASE_KEY },
    });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      box.innerHTML = `<p class="muted small">${esc(j.error || "The recording isn't available right now.")}</p>`;
      return;
    }
    const url = URL.createObjectURL(await r.blob());
    box.innerHTML = `<audio controls autoplay src="${url}"></audio>`;
  } catch {
    box.innerHTML = '<p class="muted small">The recording isn\'t available right now. Check your connection and try again.</p>';
  }
}

window.addEventListener("hashchange", route);
desktop.addEventListener("change", route);
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState === "visible" && state.worker) { route(); return; }
  if (document.visibilityState === "visible" && state.session && state.clientId) {
    sb.rpc("mark_opened").then(() => {}); await Promise.all([loadCalls(true), loadCRM(true)]); route(); }
});

// ---------- screen height on phones and tablets ----------
// Sizes the app to what's actually visible, so the tabs stay on screen and scrolling reaches the bottom.
let tallest = 0, tallestWidth = 0, keyboardWasOpen = false;
function syncScreen() {
  const vv = window.visualViewport;
  if (vv && vv.scale > 1.01) return; // leave pinch-zoom alone
  const h = Math.round(vv ? vv.height : window.innerHeight);
  if (window.innerWidth !== tallestWidth) { tallestWidth = window.innerWidth; tallest = 0; }
  tallest = Math.max(tallest, h);
  const root = document.documentElement;
  root.style.setProperty("--app-h", `${h}px`);
  if (desktop.matches) return;
  const keyboardOpen = h < tallest * 0.8;
  root.classList.toggle("keyboard-open", keyboardOpen);
  window.scrollTo(0, 0); // undo any shift iOS left behind
  if (keyboardOpen && !keyboardWasOpen) document.activeElement?.scrollIntoView?.({ block: "center" });
  keyboardWasOpen = keyboardOpen;
}
syncScreen();
window.visualViewport?.addEventListener("resize", syncScreen);
window.visualViewport?.addEventListener("scroll", syncScreen);
window.addEventListener("resize", syncScreen);
window.addEventListener("orientationchange", syncScreen);
window.addEventListener("pageshow", syncScreen);
document.addEventListener("focusout", () => setTimeout(syncScreen, 100));
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") syncScreen(); });
desktop.addEventListener("change", syncScreen);

// ---------- boot ----------
// supabase-js keeps the sign-in under this key, and clears it only when the sign-in has really ended.
// So "no session, but still saved" means it couldn't be renewed, usually because there's no signal.
const AUTH_KEY = `sb-${new URL(SUPABASE_URL).hostname.split(".")[0]}-auth-token`;

let retryTimer = null, retrying = false;
function showNoSignal() {
  state.noSignal = true;
  route();
  clearTimeout(retryTimer);
  retryTimer = setTimeout(retryStart, 10000);
}
async function retryStart() {
  if (!state.noSignal || retrying) return;
  retrying = true;
  try {
    const { data } = await sb.auth.getSession();
    await onSession(data?.session || null);
  } catch (e) { console.error(e); showNoSignal(); }
  finally { retrying = false; }
}
window.addEventListener("online", () => {
  if (state.noSignal) retryStart();
  else if (document.querySelector("#main [data-retry]")) route();
});
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") retryStart(); });
// Renewing an old sign-in on a bad connection can take half a minute: don't leave them on the logo
setTimeout(() => { if (!state.started) showNoSignal(); }, 8000);

async function onSession(session) {
  state.started = true;
  if (!session && store.get(AUTH_KEY)) { showNoSignal(); return; }
  state.session = session;
  state.email = session?.user?.email?.toLowerCase() || "";
  if (!session) {
    state.noSignal = false;
    state.clients = []; state.calls = []; state.callsFor = null; state.requestsFor = null; state.isAdmin = false; state.worker = null;
    if (state.channel) { sb.removeChannel(state.channel); state.channel = null; }
    route();
    return;
  }
  try {
    const [{ data: admin }] = await Promise.all([sb.rpc("am_i_admin"), loadClients()]);
    state.isAdmin = admin === true;
    state.worker = null;
    if (!state.clients.length) {
      const { data, error } = await sb.rpc("worker_me");
      if (error && error.code !== "PGRST202") throw error; // PGRST202: worker logins aren't in this database yet
      state.worker = data || null;
    }
  } catch (e) { console.error(e); showNoSignal(); return; }
  state.noSignal = false;
  subscribe();
  sb.rpc("mark_opened").then(() => {});
  pushResync().catch(() => {});
  if (!location.hash.startsWith("#/")) history.replaceState(null, "", "#/");
  route();
}

sb.auth.onAuthStateChange((event, session) => {
  if (event === "PASSWORD_RECOVERY") {
    state.recovery = true; state.session = session; state.started = true;
    history.replaceState(null, "", "#/");
    route();
    return;
  }
  if (event === "SIGNED_IN" || event === "SIGNED_OUT" || event === "INITIAL_SESSION") {
    if (event === "SIGNED_IN" && state.session?.user?.id === session?.user?.id && state.clients.length) return;
    setTimeout(() => onSession(session), 0);
  }
});
