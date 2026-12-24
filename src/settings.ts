import { P } from "./property";
import { addDays, Problem, token, type Day } from "./util";

type Kind = "text" | "area" | "int" | "decimal" | "seasons" | "feed";
type Field = [label: string, kind: Kind, start: string, group: string];

/** What the owner edits in the app. Starting values: [settings] in property.toml, then these. */
export const FIELDS = {
  license_number: [P.license_label, "text", "", "Legal and tax"],
  tax_rate_percent: ["Lodging tax rate, percent (0 if none)", "decimal", "0", "Legal and tax"],
  owner_name: ["Owner named in the agreement", "text", "", "Agreement"],
  contact_email: ["Contact email", "text", "", "Agreement"],
  contact_phone: ["Contact phone", "text", "", "Agreement"],
  payment_instructions: ["How guests pay (shown in the agreement and emails)", "area", "", "Agreement"],
  max_overnight: ["Maximum overnight guests", "int", "8", "Agreement"],
  max_persons: ["Maximum people at any time", "int", "10", "Agreement"],
  max_vehicles: ["Maximum vehicles", "int", "4", "Agreement"],
  min_age: ["Minimum age of primary guest", "int", "25", "Agreement"],
  late_checkout_per_hour: ["Late checkout charge per hour, dollars", "int", "100", "Agreement"],
  seasons: ["Seasons, peak first: name, first day, last day, nightly dollars, minimum nights, and if it differs the Friday and Saturday price", "seasons",
    "Summer, 06-15, 09-07, 300, 3\nRest of year, 01-01, 12-31, 200, 2", "Rates"],
  cleaning_dollars: ["Cleaning fee, dollars", "int", "150", "Rates"],
  security_dollars: ["Refundable security deposit, dollars", "int", "0", "Rates"],
  deposit_percent: ["Reservation deposit, percent", "int", "50", "Rates"],
  balance_days: ["Balance due, days before arrival", "int", "14", "Rates"],
  hold_days: ["Days an approved request is held for signature and deposit", "int", "7", "Rates"],
  airbnb_url: ["Airbnb calendar link (ends in .ics)", "feed", "", "Calendars"],
  vrbo_url: ["VRBO calendar link", "feed", "", "Calendars"],
} satisfies Record<string, Field>;
export type Key = keyof typeof FIELDS;
const KEYS = Object.keys(FIELDS) as Key[];
type NumKey = "tax_rate_percent" | "max_overnight" | "max_persons" | "max_vehicles" | "min_age" | "late_checkout_per_hour"
  | "cleaning_dollars" | "security_dollars" | "deposit_percent" | "balance_days" | "hold_days";
export type Settings = Record<Exclude<Key, NumKey | "seasons">, string> & Record<NumKey, number> &
  { seasons: Season[]; seasons_text: string; feed_token: string };
export interface Season { name: string; start: string; end: string; rate: number; min_nights: number; weekend: number }

const HOSTS: Record<string, RegExp> = { airbnb_url: /(^|\.)airbnb\.[a-z.]{2,6}$/, vrbo_url: /(^|\.)(vrbo|homeaway)\.com$/ };

/** The first season listed that covers the day wins. */
export function seasonFor(seasons: Season[], d: Day): Season | undefined {
  const k = d.slice(5);
  return seasons.find((s) => s.start <= s.end ? s.start <= k && k <= s.end : k >= s.start || k <= s.end);
}

/** Price of the night that starts on this day. Friday and Saturday nights are the weekend. */
export function nightlyRate(seasons: Season[], d: Day): number {
  const s = seasonFor(seasons, d)!;
  return [5, 6].includes(new Date(d).getUTCDay()) ? s.weekend : s.rate;
}

export function parseSeasons(text: string): Season[] {
  const out = text.split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
    const m = /^([^,]+),\s*((?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])),\s*((?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])),\s*([1-9]\d{0,5}),\s*([1-9]\d?)(?:,\s*([1-9]\d{0,5}))?$/.exec(line);
    if (!m) throw new Problem(`Season line not understood: "${line}". Write it like: Summer, 06-15, 09-07, 500, 3 or, with a weekend price, Summer, 06-15, 09-07, 500, 3, 600`);
    return { name: m[1]!, start: m[2]!, end: m[3]!, rate: Number(m[4]), min_nights: Number(m[5]), weekend: Number(m[6] ?? m[4]) };
  });
  // Every day needs a rate, or a stay could be priced at nothing.
  for (let d = "2028-01-01"; d < "2029-01-01"; d = addDays(d, 1))
    if (!seasonFor(out, d)) throw new Problem(`No season covers ${d.slice(5)}. Every day of the year needs one.`);
  return out;
}

export function clean(key: Key, value: string): string {
  const [label, kind] = FIELDS[key] as Field;
  value = value.trim().replace(/\r\n/g, "\n");
  if (kind === "int") {
    if (!/^\d{1,6}$/.test(value)) throw new Problem(`${label}: enter a whole number.`);
    if (key === "deposit_percent" && Number(value) > 100) throw new Problem(`${label}: enter 0 to 100.`);
    if ((key === "hold_days" || key === "max_overnight") && Number(value) < 1) throw new Problem(`${label}: enter 1 or more.`);
    return String(Number(value));
  }
  if (kind === "decimal" && !/^\d{1,2}(\.\d+)?$/.test(value)) throw new Problem(`${label}: enter a number such as 8.5.`);
  if (kind === "seasons") parseSeasons(value);
  if (kind === "feed" && value) {
    value = value.replace(/^webcal:\/\//, "https://");
    const u = URL.canParse(value) ? new URL(value) : null;
    if (u?.protocol !== "https:" || !HOSTS[key]!.test(u.hostname)) throw new Problem(`${label}: paste the https link from that site's calendar export.`);
  }
  return value;
}

export async function loadSettings(db: D1Database): Promise<Settings> {
  const { results } = await db.prepare("SELECT key, value FROM settings").all<{ key: string; value: string }>();
  const stored = Object.fromEntries(results.map((r) => [r.key, r.value]));
  if (!stored.feed_token) {
    await db.prepare("INSERT OR IGNORE INTO settings VALUES ('feed_token', ?)").bind(token()).run();
    stored.feed_token = (await db.prepare("SELECT value FROM settings WHERE key='feed_token'").first<string>("value"))!;
  }
  const out: Record<string, unknown> = { feed_token: stored.feed_token };
  for (const k of KEYS) {
    const [, kind, start] = FIELDS[k] as Field;
    const v = stored[k] ?? P.settings[k] ?? start;
    out[k] = kind === "int" || kind === "decimal" ? Number(v) : kind === "seasons" ? parseSeasons(v) : v;
    if (kind === "seasons") out.seasons_text = v;
  }
  return out as Settings;
}

export async function saveSettings(db: D1Database, form: Record<string, string>): Promise<void> {
  const values = KEYS.filter((k) => k in form).map((k) => [k, clean(k, form[k]!)] as const);
  const put = db.prepare("INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
  const batch = values.map(([k, v]) => put.bind(k, v));
  // A removed link must not leave its old events blocking dates.
  for (const [k, v] of values)
    if (v === "" && k.endsWith("_url"))
      batch.push(db.prepare("UPDATE channels SET events='[]', last_attempt=NULL, last_ok=NULL, error=NULL WHERE name=?").bind(k.slice(0, -4)));
  if (batch.length) await db.batch(batch);
}

/** What must be filled in before the public site takes requests. */
export const missing = (s: Settings): string[] =>
  (["license_number", "owner_name", "contact_email", "payment_instructions"] as const)
    .filter((k) => !s[k] && (k !== "license_number" || P.license_required)).map((k) => FIELDS[k][0]);
