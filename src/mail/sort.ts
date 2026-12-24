/** Works out what an email is about. Nothing here changes a booking or the calendar. */
import { addDays, daysBetween, isDay, type Day } from "../util";
import type { Channel } from "../calendar";

export const CATEGORIES = {
  booking: "New booking", cancellation: "Cancellation", inquiry: "Inquiry", guest: "Guest message",
  payout: "Payout", review: "Review", platform: "Airbnb or VRBO notice", other: "Other",
} as const;
export type Category = keyof typeof CATEGORIES;
export const NEEDS_YOU: Category[] = ["booking", "cancellation", "inquiry", "guest"];
const HOSTS: Record<Channel, RegExp> = { vrbo: /(^|\.)(vrbo|homeaway|expediagroup)\.com$/, airbnb: /(^|\.)airbnb\.com$/ };

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MON = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
const DD = "(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d\\d))?";
const SEP = "\\s*(?:-|–|—|to|through|until|thru)\\s*(?:(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*,?\\s+)?";
const WORDS = new RegExp(`\\b${MON}\\s+${DD}${SEP}(?:${MON}\\s+)?${DD}\\b`, "gi");
const NUMS = new RegExp(`\\b(\\d{1,2})/(\\d{1,2})(?:/(20\\d\\d|\\d\\d))?${SEP}(\\d{1,2})/(\\d{1,2})(?:/(20\\d\\d|\\d\\d))?\\b`, "gi");
const ISO = new RegExp(`\\b(20\\d\\d-\\d\\d-\\d\\d)${SEP}(20\\d\\d-\\d\\d-\\d\\d)\\b`, "gi");

/** First plausible stay (1 to 60 nights) in US date order. */
export function findDates(text: string, sent: Day): [Day, Day] | null {
  const make = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const year = (y?: string) => (y ? Number(y) + (Number(y) < 100 ? 2000 : 0) : 0);
  const build = (m1: number, d1: number, ya: string | undefined, m2: number, d2: number, yb: string | undefined): [Day, Day] | null => {
    let y1 = year(ya), y2 = year(yb);
    const wraps = make(2000, m2, d2) < make(2000, m1, d1);
    if (!y1 && !y2) { // no year written: the next time those dates come round
      y1 = Number(sent.slice(0, 4));
      if (make(y1, m1, d1) < addDays(sent, -7)) y1++;
    }
    y1 ||= y2 - Number(wraps);
    y2 ||= y1 + Number(wraps);
    const a = make(y1, m1, d1), b = make(y2, m2, d2);
    if (!isDay(a) || !isDay(b)) return null;
    const n = daysBetween(a, b);
    return n >= 1 && n <= 60 ? [a, b] : null;
  };
  const mon = (s: string) => MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1;
  const parts = (d: string) => [Number(d.slice(5, 7)), Number(d.slice(8)), d.slice(0, 4)] as const;
  for (const m of text.matchAll(ISO)) { const r = build(...parts(m[1]!), ...parts(m[2]!)); if (r) return r; }
  for (const m of text.matchAll(WORDS)) { const r = build(mon(m[1]!), Number(m[2]), m[3], mon(m[4] ?? m[1]!), Number(m[5]), m[6]); if (r) return r; }
  for (const m of text.matchAll(NUMS)) { const r = build(Number(m[1]), Number(m[2]), m[3], Number(m[4]), Number(m[5]), m[6]); if (r) return r; }
  return null;
}

export function platformOf(addr: string): Channel | null {
  const host = addr.slice(addr.lastIndexOf("@") + 1).toLowerCase();
  return (Object.keys(HOSTS) as Channel[]).find((k) => HOSTS[k].test(host)) ?? null;
}

const VRBO_SUBJECTS: [RegExp, Category][] = [
  [/^instant booking from /i, "booking"],
  [/^(re: )?reservation from /i, "guest"], // a message from someone who has already booked
  [/^(re: )?inquiry from /i, "inquiry"],
  [/^booking cancell?ed by /i, "cancellation"],
  [/^your reservation \S+ was cancell?ed/i, "cancellation"],
  [/^vrbo online payments\b/i, "payout"],
];
const RESERVATION = /\b(HA-[A-Z0-9]{6}|HM[A-Z0-9]{8})\b/;
/** The first reservation number in these texts. VRBO's message emails carry it only in the HTML. */
export const reservationId = (...texts: string[]) => texts.map((t) => RESERVATION.exec(t)?.[1]).find(Boolean) ?? null;

export function classify(m: { addr: string; subject: string; body: string; bulk: boolean; knownGuest: boolean; pastGuest?: boolean }): Category {
  const s = m.subject;
  const ch = platformOf(m.addr);
  if (ch) {
    // VRBO's own subject lines come first, so a guest's name can't trip the looser tests below.
    if (ch === "vrbo") for (const [re, cat] of VRBO_SUBJECTS) if (re.test(s)) return cat;
    if (/refund/i.test(s)) return "platform"; // often a returned deposit, not a cancellation
    if (/cancel/i.test(s) && !/cancell?ation polic/i.test(s)) return "cancellation";
    if (/payout|payment (sent|issued|is on)|we sent/i.test(s)) return "payout";
    if (/review/i.test(s)) return "review";
    if (/inquir|message|replied|question|request|re:/i.test(s)) return "inquiry";
    if (/instant booking|reservation (confirmed|from)|booking (confirmed|from)|new (booking|reservation)|booked/i.test(s)) return "booking";
    return "platform";
  }
  if (m.knownGuest) return "guest";
  const words = /\b(book|booking|rent|rental|available|availability|stay|lake house|cottage|cabin|vacation|week of|your (house|place|property))\b/i;
  if (!m.bulk && words.test(s + "\n" + m.body.slice(0, 1500))) return "inquiry";
  return m.pastGuest ? "guest" : "other";
}

/** VRBO mail that is or could be a guest's message. Only notices known to be something else are let through. */
export function maybeVrboMessage(addr: string, subject: string): boolean {
  return platformOf(addr) === "vrbo" && !["booking", "cancellation", "payout"].includes(classify({ addr, subject, body: "", bulk: false, knownGuest: false }));
}

export function htmlToText(h: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " ", ndash: "–", mdash: "—", rsquo: "’" };
  return h.replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, " ").replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d)[^>]*>/gi, "\n").replace(/<[^>]+>/g, " ")
    .replace(/&#(\d{1,6});/g, (_, n) => (Number(n) <= 0x10ffff ? String.fromCodePoint(Number(n)) : " ")).replace(/&(\w+);/g, (x, n) => named[n] ?? x);
}
export const tidy = (t: string) => t.replace(/\r/g, "").replace(/[^\S\n]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim().slice(0, 20_000);
