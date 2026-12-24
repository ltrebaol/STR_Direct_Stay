/**
 * Two-way calendar sync with Airbnb and VRBO over iCal links.
 *
 * Each channel polls our export link and we poll theirs. Two rules keep that loop honest:
 *
 * 1. A channel's export never contains that channel's own reservations.
 * 2. Airbnb and VRBO can republish dates they imported from us as their own "not available"
 *    blocks. If we believed those, a cancelled stay could stay blocked forever, because each
 *    calendar would keep confirming the other. So a plain block on nights we handed to that
 *    channel in the last 48 hours is ignored. A real reservation is never ignored: if it
 *    overlaps another source, it is reported as a double booking.
 */
import { addDays, inHours, nights, now, ranges, sha256, today, type Day } from "./util";
import type { Settings } from "./settings";

export const CHANNELS = ["airbnb", "vrbo"] as const;
export type Channel = (typeof CHANNELS)[number];
export const LABEL: Record<Channel, string> = { airbnb: "Airbnb", vrbo: "VRBO" };
export const HOLDING = "('approved','signed','confirmed')";

export interface CalEvent { start: Day; end: Day; summary: string; reservation: boolean }
export interface ChannelRow { name: Channel; last_attempt: string | null; last_ok: string | null; error: string | null; events: CalEvent[]; exported: Record<Day, string> }
export interface Snapshot {
  stays: { id: number; name: string; arrival: Day; departure: Day }[];
  blocks: { id: number; start: Day; end: Day; reason: string }[];
  channels: ChannelRow[];
}

export async function snapshot(db: D1Database): Promise<Snapshot> {
  const [a, b, c] = await db.batch([
    db.prepare(`SELECT id, name, arrival, departure FROM bookings WHERE status IN ${HOLDING} AND departure >= ?`).bind(today()),
    db.prepare("SELECT * FROM blocks WHERE end >= ? ORDER BY start").bind(today()),
    db.prepare("SELECT * FROM channels ORDER BY name"),
  ]);
  const channels = (c!.results as Record<string, string>[]).map((r) => ({ ...r, events: JSON.parse(r.events!), exported: JSON.parse(r.exported!) }));
  return { stays: a!.results, blocks: b!.results, channels } as Snapshot;
}

/** source -> night -> label. Sources: airbnb, vrbo, direct:ID, block:ID. */
export function occupied(s: Snapshot, exceptBooking?: number): Map<string, Map<Day, string>> {
  const out = new Map<string, Map<Day, string>>();
  const add = (src: string, n: Day, label: string) => (out.get(src) ?? out.set(src, new Map()).get(src)!).set(n, label);
  for (const b of s.stays) if (b.id !== exceptBooking) for (const n of nights(b.arrival, b.departure)) add(`direct:${b.id}`, n, b.name);
  for (const b of s.blocks) for (const n of nights(b.start, b.end)) add(`block:${b.id}`, n, b.reason || "Blocked");
  const cutoff = inHours(-48);
  for (const c of s.channels)
    for (const e of [...c.events].sort((x, y) => Number(x.reservation) - Number(y.reservation)))
      for (const n of nights(e.start, e.end))
        if (e.reservation || (c.exported[n] ?? "") < cutoff) add(c.name, n, e.summary);
  return out;
}

export const taken = (occ: Map<string, Map<Day, string>>) => new Set([...occ.values()].flatMap((m) => [...m.keys()]));
export const isFree = (s: Snapshot, a: Day, d: Day, exceptBooking?: number) => {
  const t = taken(occupied(s, exceptBooking));
  return !nights(a, d).some((n) => t.has(n));
};

export function conflicts(s: Snapshot): { sources: string[]; start: Day; end: Day }[] {
  const byNight = new Map<Day, string[]>(), from = today();
  for (const [src, ns] of occupied(s)) if (!src.startsWith("block:")) for (const n of ns.keys()) if (n >= from) byNight.set(n, [...(byNight.get(n) ?? []), src]);
  const groups = new Map<string, Day[]>();
  for (const [n, srcs] of byNight) if (srcs.length > 1) { const k = srcs.sort().join(); groups.set(k, [...(groups.get(k) ?? []), n]); }
  return [...groups].flatMap(([k, ns]) => ranges(ns).map(([start, end]) => ({ sources: k.split(","), start, end })));
}

export function parseIcs(text: string): CalEvent[] {
  // A login page or a cut-off download must not look like an empty calendar.
  if (!/^\s*BEGIN:VCALENDAR/.test(text) || !/END:VCALENDAR\s*$/.test(text)) throw new Error("not a complete calendar file");
  const out: CalEvent[] = [];
  let ev: Record<string, string> | null = null;
  for (const line of text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/)) {
    if (line === "BEGIN:VEVENT") ev = {};
    else if (line === "END:VEVENT" && ev) {
      const at = (k: string) => { const m = /^(\d{4})(\d\d)(\d\d)/.exec(ev![k] ?? ""); return m ? `${m[1]}-${m[2]}-${m[3]}` : null; };
      const start = at("DTSTART"), end = at("DTEND"), summary = ev.SUMMARY ?? "";
      if (start && ev.STATUS !== "CANCELLED") out.push({ start, end: end && end > start ? end : addDays(start, 1), summary, reservation: /^\s*reserved/i.test(summary) });
      ev = null;
    } else if (ev) {
      const m = /^([A-Z-]+)(?:;(?:[^:"]|"[^"]*")*)?:(.*)$/i.exec(line);
      if (m) ev[m[1]!.toUpperCase()] = m[2]!.replace(/\\([,;\\])/g, "$1");
    }
  }
  return out;
}

/** Refreshes both channels. On a failure the last good copy stays in force. Returns the ones that failed. */
export async function syncAll(db: D1Database, s: Settings): Promise<Channel[]> {
  const results = await Promise.all(CHANNELS.map(async (ch) => {
    const url = s[`${ch}_url`];
    if (!url) return null;
    try {
      const r = await fetch(url, { headers: { "User-Agent": "calendar-sync/1.0" }, signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const events = parseIcs(await r.text()).filter((e) => e.end >= today());
      await db.prepare("UPDATE channels SET events=?1, last_attempt=?2, last_ok=?2, error=NULL WHERE name=?3").bind(JSON.stringify(events), now(), ch).run();
      return null;
    } catch (e) {
      // The link is a secret, so only our own short messages are stored.
      const m = String((e as Error).message), why = /^(HTTP \d+|not a complete calendar file)$/.test(m) ? m : "no answer";
      await db.prepare("UPDATE channels SET last_attempt=?, error=? WHERE name=?").bind(now(), why, ch).run();
      return ch;
    }
  }));
  return results.filter((x) => x !== null);
}

export async function exportIcs(db: D1Database, ch: Channel): Promise<string> {
  const snap = await snapshot(db), from = addDays(today(), -1), stamp = now().replace(/[-:]/g, "");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Direct Stay//Calendar//EN"];
  const old = snap.channels.find((c) => c.name === ch)!.exported, cutoff = inHours(-72);
  const sent = Object.fromEntries(Object.entries(old).filter(([, at]) => at >= cutoff));
  for (const [src, ns] of occupied(snap)) {
    if (src === ch) continue;
    for (const [a, d] of ranges([...ns.keys()].filter((n) => n >= from))) {
      const uid = (await sha256(src + a + d)).slice(0, 24);
      // Never a guest name.
      lines.push("BEGIN:VEVENT", `UID:${uid}@direct-stay`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${a.replaceAll("-", "")}`,
        `DTEND;VALUE=DATE:${d.replaceAll("-", "")}`, "SUMMARY:Not available", "END:VEVENT");
      for (const n of nights(a, d)) sent[n] = now();
    }
  }
  await db.prepare("UPDATE channels SET exported=? WHERE name=?").bind(JSON.stringify(sent), ch).run();
  return [...lines, "END:VCALENDAR", ""].join("\r\n");
}
