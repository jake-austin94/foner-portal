// weather: the next week's daytime weather for one place in the UK.
// Deploy with JWT verification OFF: it checks the caller itself, so owners and their workers can both use it.
//
//   { action: "forecast", lat, lon }  -> { place, days, until }
//   { action: "find", q }             -> { places }   town or postcode, for people who don't share their location
//
// Forecasts: MET Norway (CC BY 4.0, credited in the app). Places: postcodes.io.
// Coordinates are rounded to about a kilometre before they leave here, and nothing is stored.
import { createClient } from "npm:@supabase/supabase-js@2";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "";
const MET = Deno.env.get("MET_URL") ?? "https://api.met.no";
const PLACES = Deno.env.get("PLACES_URL") ?? "https://api.postcodes.io";
const UA = "foner/1.0 https://app.foner.uk"; // MET Norway's terms ask every app to say who it is

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
class Stop extends Error { constructor(public status: number, message: string) { super(message); } }
// deno-lint-ignore no-explicit-any
type Any = any;

const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
function london(t: string) {
  const p = Object.fromEntries(parts.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

// Hourly steps for the first two or three days, then six-hourly. A cleaner cares about the working day,
// so each day covers 6am to 7pm, unless that has already passed.
export function summarise(series: Any[]) {
  const days = new Map<string, Any[]>();
  let covered = 0; // so a six-hour block never counts the same rain twice
  for (const s of series) {
    const at = Date.parse(s.time), one = s.data?.next_1_hours, six = s.data?.next_6_hours, block = one ?? six;
    if (!block || at < covered) continue;
    covered = at + (one ? 1 : 6) * 3600000;
    const { day, hour } = london(s.time), now = s.data.instant?.details ?? {};
    if (!days.has(day)) days.set(day, []);
    days.get(day)!.push({ hour, temp: now.air_temperature, wind: now.wind_speed, rain: block.details?.precipitation_amount ?? 0, code: String(block.summary?.symbol_code ?? "") });
  }
  return [...days].slice(0, 9).map(([day, all]) => {
    const work = all.filter((x) => x.hour >= 6 && x.hour < 19), use = work.length ? work : all;
    const nums = (k: string) => use.map((x) => x[k]).filter((n) => typeof n === "number");
    const rain = Math.round(use.reduce((a, x) => a + x.rain, 0) * 10) / 10;
    const has = (r: RegExp) => use.some((x) => r.test(x.code));
    const count = (r: RegExp) => use.filter((x) => r.test(x.code)).length;
    const sky = has(/thunder/) ? "thunder" : has(/snow|sleet/) && rain >= 0.2 ? "snow" : rain >= 1 ? "rain" : rain >= 0.2 ? "showers"
      : count(/^fog/) * 2 > use.length ? "fog" : count(/^(clearsky|fair)/) * 2 >= use.length ? "sun"
      : count(/^(clearsky|fair|partlycloudy)/) * 2 >= use.length ? "part" : "cloud";
    return { day, sky, temp: nums("temp").length ? Math.round(Math.max(...nums("temp"))) : null, rain, wind: nums("wind").length ? Math.round(Math.max(...nums("wind")) * 2.23694) : null };
  });
}

async function get(url: string) {
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
  if (res.status === 404) { await res.body?.cancel(); return { res, body: null }; }
  if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
  return { res, body: await res.json() as Any };
}

async function forecast(b: Any) {
  if (typeof b.lat !== "number" || typeof b.lon !== "number" || !(b.lat > 49 && b.lat < 61.5 && b.lon > -9 && b.lon < 2.5)) throw new Stop(400, "foner only has weather for the UK.");
  const lat = b.lat.toFixed(2), lon = b.lon.toFixed(2);
  const name = get(`${PLACES}/postcodes?lon=${lon}&lat=${lat}&widesearch=true`).then(({ body }) => {
    const p = body?.result?.[0];
    return p ? (p.parish && !/unparished/i.test(p.parish) ? p.parish : p.admin_district) ?? null : null;
  }).catch(() => null); // the name is a nicety, so never hold up the forecast for it
  const { res, body } = await get(`${MET}/weatherapi/locationforecast/2.0/compact?lat=${lat}&lon=${lon}`);
  const days = summarise(body?.properties?.timeseries ?? []);
  if (!days.length) throw new Error("empty forecast");
  // MET Norway asks for no repeat request before this time. The app keeps the answer until then.
  const until = Math.max(Date.parse(res.headers.get("expires") ?? "") || 0, Date.now() + 30 * 60000);
  return { place: await name, days, until };
}

async function find(b: Any) {
  const q = String(b.q ?? "").trim().replace(/\s+/g, " ");
  if (q.length < 2 || q.length > 60) throw new Stop(400, "Type a town or postcode.");
  const pc = q.toUpperCase().replace(/ /g, "");
  const kind = /^[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}$/.test(pc) ? "postcodes" : /^[A-Z]{1,2}\d[A-Z\d]?$/.test(pc) ? "outcodes" : null;
  if (kind) {
    const r = (await get(`${PLACES}/${kind}/${pc}`)).body?.result;
    if (typeof r?.latitude !== "number") throw new Stop(404, "Can't find that postcode. Check it and try again.");
    return { places: [{ name: kind === "outcodes" ? pc : pc.replace(/(...)$/, " $1"), lat: r.latitude, lon: r.longitude }] };
  }
  const seen = new Set<string>(), places = [];
  for (const p of (await get(`${PLACES}/places?q=${encodeURIComponent(q)}&limit=20`)).body?.result ?? []) {
    const name = p.name_1, area = p.county_unitary || p.district_borough || p.region, key = `${name}|${area}`;
    if (!name || typeof p.latitude !== "number" || seen.has(key)) continue;
    seen.add(key); places.push({ name, area: area ?? null, lat: p.latitude, lon: p.longitude });
  }
  if (!places.length) throw new Stop(404, "Can't find that place. Try a postcode instead.");
  const exact = places.filter((p) => p.name.toLowerCase() === q.toLowerCase());
  return { places: (exact.length ? exact : places).slice(0, 6) };
}

if (Deno.env.get("SUPABASE_URL")) Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const auth = req.headers.get("Authorization") ?? "";
    const { data, error } = await createClient(SB_URL, SB_ANON, { auth: { persistSession: false } }).auth.getUser(auth.replace(/^Bearer /, ""));
    if (error || !data?.user) throw new Stop(401, "Sign in required");
    const b = await req.json().catch(() => ({}));
    if (b?.action === "forecast") return json(await forecast(b));
    if (b?.action === "find") return json(await find(b));
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    if (e instanceof Stop) return json({ error: e.message }, e.status);
    console.error("weather", e);
    return json({ error: "Couldn't get the forecast. Try again in a few minutes." }, 502);
  }
});
