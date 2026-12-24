import PostalMime from "postal-mime";
import { quote } from "../bookings";
import { isFree, LABEL, occupied, taken, type Snapshot } from "../calendar";
import { emailsOf } from "../guests";
import type { Settings } from "../settings";
import { addDays, longDate, money, nights, now, Problem, today, type Day, type Env } from "../util";
import { classify, findDates, htmlToText, maybeVrboMessage, NEEDS_YOU, platformOf, reservationId, tidy, type Category } from "./sort";
import { type Box, MailError, sendMail, withInbox } from "./wire";

export interface Message {
  id: number; message_id: string; from_name: string; from_addr: string; verified: number; subject: string; date: string; body: string;
  category: Category; reservation_id: string | null; arrival: Day | null; departure: Day | null; booking_id: number | null; handled: number;
}
export const connected = (env: Env) => Boolean(env.GMAIL_ADDRESS && env.GMAIL_APP_PASSWORD);
export const readsVrboMessages = (env: Env) => env.READ_VRBO_MESSAGES === "true";
const PER_RUN = 15; // keeps each run short; the next run carries on where this one stopped

export async function store(db: D1Database, raw: Uint8Array, guests: Map<string, number | null>): Promise<boolean> {
  const m = await PostalMime.parse(raw);
  const head = (k: string) => m.headers.find((h) => h.key === k)?.value ?? "";
  const addr = (m.from?.address ?? "").toLowerCase(), subject = m.subject ?? "";
  const body = tidy(m.text?.trim() ? m.text : htmlToText(m.html ?? ""));
  const at = isNaN(Date.parse(m.date ?? "")) ? now() : new Date(m.date!).toISOString().slice(0, 19) + "Z";
  // Only the first of these headers is Gmail's own. A sender can write the ones below it.
  const auth = head("authentication-results").trim().toLowerCase();
  const verified = auth.startsWith("mx.google.com") && auth.includes("dmarc=pass");
  const booking = guests.get(addr) ?? null;
  const category = classify({ addr, subject, body, bulk: Boolean(head("list-unsubscribe")), knownGuest: booking !== null, pastGuest: guests.has(addr) });
  const all = subject + "\n" + body;
  // A payout covers several reservations, so it isn't tied to one.
  const rid = category === "payout" ? null : reservationId(subject, body, platformOf(addr) ? m.html ?? "" : "");
  let dates = NEEDS_YOU.includes(category) ? findDates(all, at.slice(0, 10)) : null;
  if (!dates && rid && verified && NEEDS_YOU.includes(category)) { // use the dates last given for this reservation
    const p = await db.prepare("SELECT arrival, departure FROM messages WHERE reservation_id=? AND verified=1 AND arrival IS NOT NULL ORDER BY date DESC LIMIT 1").bind(rid).first<{ arrival: Day; departure: Day }>();
    if (p) dates = [p.arrival, p.departure];
  }
  // VRBO can send one message two or three times. Extra copies are kept, but don't ask for attention again.
  const repeat = platformOf(addr) ? await db.prepare("SELECT 1 x FROM messages WHERE from_addr=? AND subject=? AND body=? AND verified=? AND reservation_id IS ? AND abs(julianday(date)-julianday(?))<1 LIMIT 1")
    .bind(addr, subject, body, Number(verified), rid, at).first("x") : null;
  let mid = (m.messageId ?? "").trim();
  if (!mid) {
    const h = await crypto.subtle.digest("SHA-256", raw);
    mid = `<${[...new Uint8Array(h)].map((b) => b.toString(16)).join("")}@no-id>`;
  }
  const r = await db.prepare(`INSERT OR IGNORE INTO messages(message_id,from_name,from_addr,verified,subject,date,body,category,reservation_id,arrival,departure,booking_id,handled)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(mid, m.from?.name ?? "", addr, Number(verified), subject, at, body, category,
      rid, dates?.[0] ?? null, dates?.[1] ?? null, booking, Number(Boolean(repeat))).run();
  return r.meta.changes > 0;
}

/** With VRBO messages off, looks at sender and subject only, so a guest's message is never opened or stored. */
async function skip(env: Env, inbox: Box, uid: number): Promise<boolean> {
  if (readsVrboMessages(env)) return false;
  const raw = await inbox.heading(uid);
  if (!raw) return true;
  const m = await PostalMime.parse(raw);
  return maybeVrboMessage((m.from?.address ?? "").toLowerCase(), m.subject ?? "");
}

/** Pulls inbox mail we haven't seen. Returns how many messages were new. */
export async function fetchNew(env: Env): Promise<number> {
  const db = env.DB, d = addDays(today(), -30);
  const since = `${Number(d.slice(8))}-${new Date(d).toLocaleString("en-US", { month: "short", timeZone: "UTC" })}-${d.slice(0, 4)}`;
  let fresh = 0;
  try {
    const box = (await db.prepare("SELECT uidvalidity, last_uid FROM mailbox").first<{ uidvalidity: number | null; last_uid: number }>())!;
    const { results } = await db.prepare("SELECT lower(email) email, MAX(id) id FROM bookings WHERE status<>'declined' GROUP BY lower(email)").all<{ email: string; id: number }>();
    const past = await db.prepare("SELECT email, other_emails FROM guests").all<{ email: string; other_emails: string }>();
    // Everyone on the guest list, then the booking for those who have one here.
    const guests = new Map<string, number | null>([...past.results.flatMap((g) => emailsOf(g).map((e) => [e, null] as const)), ...results.map((r) => [r.email, r.id] as const)]);
    await withInbox(env, since, async (inbox) => {
      let last = inbox.uidvalidity === box.uidvalidity ? box.last_uid : 0;
      try {
        for (const uid of inbox.uids.filter((u) => u > last).slice(0, PER_RUN)) {
          const raw = (await skip(env, inbox, uid)) ? null : await inbox.fetch(uid);
          if (raw) try { fresh += Number(await store(db, raw, guests)); } catch (e) { console.error("Skipped an email that couldn't be parsed", (e as Error).name); }
          last = uid;
        }
      } finally {
        await db.prepare("UPDATE mailbox SET uidvalidity=?, last_uid=?").bind(inbox.uidvalidity, last).run();
      }
    });
    await db.prepare("UPDATE mailbox SET last_ok=?, error=NULL").bind(now()).run();
  } catch (e) {
    await db.prepare("UPDATE mailbox SET error=?").bind(e instanceof MailError ? e.message : "Couldn't reach Gmail").run();
  }
  return fresh;
}

/** One line on what a message means for the calendar. */
export function advice(s: Settings, snap: Snapshot, m: Message): string {
  if (!m.arrival || !m.departure) return "";
  const span = `${longDate(m.arrival)} to ${longDate(m.departure)}`, mine = nights(m.arrival, m.departure);
  if (m.arrival < today()) return span;
  const occ = occupied(snap), ch = platformOf(m.from_addr), there = ch && occ.get(ch);
  if (ch && m.category === "booking")
    return mine.every((n) => there?.has(n)) ? `${span} is on the calendar.` : `${span} isn't on the ${LABEL[ch]} calendar here yet. Refresh the calendars.`;
  if (ch && m.category === "cancellation")
    return mine.some((n) => there?.has(n)) ? `${span} still shows as taken on ${LABEL[ch]}. Refresh the calendars.` : `${span} is free again on ${LABEL[ch]}.`;
  if (m.category === "inquiry") {
    const t = taken(occ), clash = mine.filter((n) => t.has(n)).length;
    if (there && mine.every((n) => there.has(n))) return `${span} is booked on ${LABEL[ch!]}. This may be the guest who booked it.`;
    if (clash) return `${span}: already taken for ${clash} of ${mine.length} nights.`;
    try { return `${span} is free. ${mine.length} nights come to ${money(quote(s, m.arrival, m.departure).total)}, tax included.`; }
    catch (e) { if (e instanceof Problem) return `${span} is free, but: ${e.message}`; throw e; }
  }
  return span;
}

export function draftReply(s: Settings, snap: Snapshot, m: Message, site: string): string {
  const hi = `Hi ${(m.from_name || "there").split(/[\s,]/)[0]},\n\n`, bye = `\n\n${s.owner_name}`;
  if (m.category !== "inquiry" || platformOf(m.from_addr)) return hi + "\n" + bye;
  const thanks = hi + "Thank you for your interest in the house. ";
  if (!m.arrival || !m.departure || m.arrival < today())
    return thanks + `Open dates and prices are here: ${site}/#dates\n\nWhich dates did you have in mind, and how many people?` + bye;
  const span = `${longDate(m.arrival)} to ${longDate(m.departure)}`;
  if (!isFree(snap, m.arrival, m.departure)) return thanks + `I'm sorry, ${span} is already taken. Open dates are on our calendar: ${site}/#dates` + bye;
  try {
    const q = quote(s, m.arrival, m.departure);
    return thanks + `${span} is open. My price estimate for ${q.nights} nights is ${money(q.total)}, including the cleaning fee and tax. The final price is the one in the agreement we both sign.\n\nYou can request those dates here: ${site}/?arrival=${m.arrival}&departure=${m.departure}#book` + bye;
  } catch (e) { if (e instanceof Problem) return thanks + e.message + bye; throw e; }
}

export interface Outgoing { id: number; booking_id: number | null; to_addr: string; subject: string; body: string; in_reply_to: string | null; status: "waiting" | "sending" | "sent" | "failed"; error: string | null; created_at: string; sent_at: string | null }
export const sendingOn = (env: Env) => env.SEND_EMAIL === "true" && connected(env);

export async function queue(env: Env, m: { to: string; subject: string; body: string; bookingId?: number | null; inReplyTo?: string }): Promise<Outgoing["status"]> {
  const id = (await env.DB.prepare("INSERT INTO outbox(booking_id,to_addr,subject,body,in_reply_to,created_at) VALUES (?,?,?,?,?,?) RETURNING id")
    .bind(m.bookingId ?? null, m.to, m.subject.replace(/\s+/g, " ").trim(), m.body, m.inReplyTo ?? null, now()).first<number>("id"))!;
  if (!sendingOn(env)) return "waiting";
  return (await send(env, id)) ? "sent" : "failed";
}

export async function send(env: Env, id: number): Promise<boolean> {
  // Claim the row first, so two clicks can't send the same message twice.
  const o = await env.DB.prepare("UPDATE outbox SET status='sending' WHERE id=? AND status IN ('waiting','failed') RETURNING *").bind(id).first<Outgoing>();
  if (!o) return false;
  try {
    await sendMail(env, { to: o.to_addr, subject: o.subject, body: o.body, inReplyTo: o.in_reply_to });
  } catch (e) {
    await env.DB.prepare("UPDATE outbox SET status='failed', error=? WHERE id=?").bind(e instanceof MailError ? e.message : "Couldn't reach Gmail", id).run();
    return false;
  }
  await env.DB.prepare("UPDATE outbox SET status='sent', sent_at=?, error=NULL WHERE id=?").bind(now(), id).run();
  return true;
}
