import { P } from "./property";

export interface Env {
  DB: D1Database;
  ADMIN_PASSWORD: string;
  GMAIL_ADDRESS?: string;
  GMAIL_APP_PASSWORD?: string;
  SEND_EMAIL?: string;
  READ_VRBO_MESSAGES?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  /** Tests only: "host:port" of a plain-text mail server. */
  TEST_MAIL_SERVER?: string;
}

/** A rule stopped the action. The text is shown to the person. */
export class Problem extends Error {}

/** Calendar days are plain YYYY-MM-DD strings everywhere. */
export type Day = string;
export const addDays = (d: Day, n: number): Day => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
export const daysBetween = (a: Day, b: Day) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
export const today = (): Day => new Intl.DateTimeFormat("en-CA", { timeZone: P.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
export const isDay = (s: string) => /^20\d\d-\d\d-\d\d$/.test(s) && !isNaN(Date.parse(s)) && addDays(s, 0) === s;
export function day(s: string, label: string): Day {
  if (!isDay(s)) throw new Problem(`${label}: pick a date.`);
  return s;
}
export function nights(a: Day, b: Day): Day[] {
  const out: Day[] = [];
  for (let d = a; d < b; d = addDays(d, 1)) out.push(d);
  return out;
}
/** Groups nights into [first night, departure day] pairs. */
export function ranges(ns: Iterable<Day>): [Day, Day][] {
  const out: [Day, Day][] = [];
  for (const n of [...ns].sort()) {
    const last = out.at(-1);
    if (last && last[1] === n) last[1] = addDays(n, 1);
    else out.push([n, addDays(n, 1)]);
  }
  return out;
}
const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...o });
const LONG = fmt({ year: "numeric", month: "long", day: "numeric" }), SHORT = fmt({ month: "short", day: "numeric" });
export const longDate = (d: string) => LONG.format(new Date(d.slice(0, 10)));
export const shortDate = (d: string) => SHORT.format(new Date(d.slice(0, 10)));

export const now = () => new Date().toISOString().slice(0, 19) + "Z";
export const inHours = (h: number) => new Date(Date.now() + h * 36e5).toISOString().slice(0, 19) + "Z";

export const money = (cents: number) => (cents < 0 ? "-" : "") + "$" + (Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 });
export function cents(text: string, label: string): number {
  const t = text.replace(/[,$\s]/g, "");
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(t)) throw new Problem(`${label}: enter dollars, such as 1750 or 1750.50.`);
  const [whole, frac = ""] = t.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const token = () => {
  const b = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_");
};
export async function sha256(s: string): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
/** Compares digests, so timing says nothing about the secret. */
export async function same(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}
