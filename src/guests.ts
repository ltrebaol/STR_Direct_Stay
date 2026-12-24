/** The guest list: past stays, notes and the do-not-rent mark. Only the owner sees it. */
import type { Booking } from "./bookings";
import { P } from "./property";
import { cents, daysBetween, inHours, isDay, now, Problem, token, type Day } from "./util";

export const MARKETING = { unknown: "Not asked", yes: "Said yes", opted_out: "Opted out" } as const;
export interface Guest {
  id: number; name: string; email: string; phone: string; other_emails: string; notes: string; marketing: keyof typeof MARKETING;
  do_not_rent: number; do_not_rent_reason: string; do_not_rent_at: string | null; created_at: string; mail_token: string;
}
/** What people agree to, word for word. It is stored with each yes. */
export const WORDING = {
  booking: "Email me now and then about open dates and returning guest offers",
  list: `Yes, email me now and then about open dates and offers at ${P.name}. I can stop at any time.`,
};
export interface Consent { at: string; marketing: Guest["marketing"]; how: string; wording: string }
export interface PastStay { source: string; arrival: Day; departure: Day; reservation_id: string; cents: number | null; notes: string }
type Contact = Pick<Guest, "name" | "email" | "phone"> & { other_emails?: string };

// ---------- who is who ----------

const EMAIL = /^[^@\s<>",;:\\()\[\]]+@[^@\s<>",;:\\()\[\]]+\.[a-z0-9-]{2,}$/i;
export const isEmail = (s: string) => s.length <= 200 && EMAIL.test(s);
export const oneLine = (s: string | undefined, most: number) => (s ?? "").trim().replace(/\s+/g, " ").slice(0, most);
const nameKey = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const lastName = (s: string) => nameKey(s).split(" ").at(-1)!;
const phoneKey = (s: string) => { const d = s.replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : ""; };
export const emailsOf = (g: { email: string; other_emails?: string }) => [g.email, ...(g.other_emails ?? "").split(/[;,\s]+/)].map((x) => x.trim().toLowerCase()).filter(Boolean);

/** Lookup by email, then by phone with the same last name (families share phones), then by name when there is nothing else to go on. */
class Directory<T extends Contact> {
  private emails = new Map<string, T>(); private phones = new Map<string, T>(); private names = new Map<string, T[]>();
  constructor(list: T[]) { for (const g of list) this.add(g); }
  add(g: T) {
    for (const e of emailsOf(g)) if (!this.emails.has(e)) this.emails.set(e, g);
    const p = phoneKey(g.phone), n = nameKey(g.name), same = this.names.get(n) ?? [];
    if (p) this.phones.set(`${p} ${lastName(g.name)}`, g);
    if (!same.includes(g)) this.names.set(n, [...same, g]);
  }
  find(c: Contact): T | undefined {
    for (const e of emailsOf(c)) { const g = this.emails.get(e); if (g) return g; }
    const p = phoneKey(c.phone), byPhone = p ? this.phones.get(`${p} ${lastName(c.name)}`) : undefined;
    if (byPhone) return byPhone;
    const named = this.names.get(nameKey(c.name)) ?? [];
    if (!c.email && !p) return named.length === 1 ? named[0] : undefined;
    return named.find((g) => !g.email && !g.phone);
  }
}

export interface Flagged { id: number; name: string; reason: string; by: string }
/** Do-not-rent guests who share an email, a phone or a full name with this person. Looser than find(), because a person decides. */
export async function flagged(db: D1Database, c: Contact): Promise<Flagged[]> {
  const { results } = await db.prepare("SELECT * FROM guests WHERE do_not_rent=1").all<Guest>();
  const mails = emailsOf(c), phone = phoneKey(c.phone), name = nameKey(c.name);
  return results.flatMap((g) => {
    const by = emailsOf(g).some((e) => mails.includes(e)) ? "email" : phone && phoneKey(g.phone) === phone ? "phone number" : name && nameKey(g.name) === name ? "name" : null;
    return by ? [{ id: g.id, name: g.name, reason: g.do_not_rent_reason, by }] : [];
  });
}

/** Ties a booking to the guest list, adding the guest if they're new. */
export async function attach(db: D1Database, b: Booking): Promise<void> {
  let id = b.guest_id;
  if (!id) {
    const { results } = await db.prepare("SELECT * FROM guests").all<Guest>();
    id = new Directory(results).find(b)?.id ?? null;
  }
  id ??= (await db.prepare("INSERT INTO guests(name,email,phone,created_at) VALUES (?,?,?,?) RETURNING id").bind(b.name, b.email, b.phone, now()).first<number>("id"))!;
  await db.batch([
    db.prepare("UPDATE bookings SET guest_id=? WHERE id=?").bind(id, b.id),
    db.prepare("UPDATE guests SET email=CASE email WHEN '' THEN ?1 ELSE email END, phone=CASE phone WHEN '' THEN ?2 ELSE phone END WHERE id=?3").bind(b.email, b.phone, id)]);
  if (b.marketing_ok && (await db.prepare("SELECT marketing FROM guests WHERE id=?").bind(id).first("marketing")) === "unknown")
    await setMarketing(db, id, "yes", "Ticked the box when asking to book", WORDING.booking, b.created_at);
}

// ---------- marketing emails: who said yes, and when ----------

export async function setMarketing(db: D1Database, id: number, to: Guest["marketing"], how: string, wording = "", at = now()): Promise<void> {
  await db.batch([
    db.prepare("UPDATE guests SET marketing=? WHERE id=?").bind(to, id),
    db.prepare("INSERT INTO consents(guest_id,at,marketing,how,wording) VALUES (?,?,?,?,?)").bind(id, at, to, how, wording)]);
}

/** Someone filled in the mailing list form. Nothing counts until they press the button in the email. */
export async function signUp(db: D1Database, name: string, email: string): Promise<string> {
  const t = token();
  await db.prepare("INSERT INTO signups(token,name,email,wording,at) VALUES (?,?,?,?,?)").bind(t, name, email, WORDING.list, now()).run();
  return t;
}
export const dropOldSignUps = (db: D1Database) => db.prepare("DELETE FROM signups WHERE at < ?").bind(inHours(-24 * 30)).run();

export interface MailPreference { email: string; on: boolean; token: string }
export async function mailPreference(db: D1Database, t: string): Promise<MailPreference | null> {
  if (t.length < 20) return null;
  const s = await db.prepare("SELECT email FROM signups WHERE token=?").bind(t).first<{ email: string }>();
  if (s) return { email: s.email, on: false, token: t };
  const g = await db.prepare("SELECT email, marketing FROM guests WHERE mail_token=?").bind(t).first<Guest>();
  return g ? { email: g.email, on: g.marketing !== "opted_out", token: t } : null;
}

/** Acts on the button behind a guest's private link. Returns the token of their lasting link. */
export async function choose(db: D1Database, t: string, on: boolean): Promise<string> {
  const s = await db.prepare("DELETE FROM signups WHERE token=? RETURNING *").bind(t).first<{ name: string; email: string; wording: string; at: string }>();
  if (s) {
    if (!on) return t;
    const { results } = await db.prepare("SELECT * FROM guests").all<Guest>(), mine = s.email.toLowerCase();
    const known = results.find((g) => g.email.toLowerCase() === mine) ?? results.find((g) => emailsOf(g).includes(mine));
    const id = known?.id ?? (await db.prepare("INSERT INTO guests(name,email,mail_token,created_at) VALUES (?,?,?,?) RETURNING id").bind(s.name, s.email, t, now()).first<number>("id"))!;
    await setMarketing(db, id, "yes", `Joined on the website on ${s.at.slice(0, 10)}, then confirmed by email`, s.wording);
    if (known) await db.prepare("UPDATE guests SET mail_token=? WHERE id=? AND mail_token=''").bind(t, id).run();
    return known?.mail_token || t;
  }
  const { results } = await db.prepare("SELECT * FROM guests").all<Guest>(), me = results.find((g) => g.mail_token === t);
  if (!me) throw new Problem("This link doesn't work any more.");
  // A no covers every record that shares the address.
  const same = on ? [me] : results.filter((g) => g === me || emailsOf(g).some((e) => emailsOf(me).includes(e)));
  for (const g of same) await setMarketing(db, g.id, on ? "yes" : "opted_out", "Used their private link", on ? WORDING.list : "");
  return t;
}

// ---------- reading and changing the list ----------

export const SHOW = { all: "Everyone", yes: "Said yes to emails", mail: "Haven't said no to emails", blocked: "Do not rent" } as const;
export type Show = keyof typeof SHOW;
const WHERE: Record<Show, string> = { all: "1", yes: "do_not_rent=0 AND marketing='yes' AND email<>''", mail: "do_not_rent=0 AND marketing<>'opted_out' AND email<>''", blocked: "do_not_rent=1" };
export interface GuestRow extends Guest { stays: number; last: Day | null; through: string | null }

export async function list(db: D1Database, show: Show, q = "", most = 500): Promise<GuestRow[]> {
  const like = `%${q.trim().toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
  return (await db.prepare(`WITH visits AS (SELECT guest_id, departure, source FROM stays UNION ALL SELECT guest_id, departure, 'direct' FROM bookings WHERE status='confirmed' AND guest_id IS NOT NULL),
      counts AS (SELECT guest_id, COUNT(*) stays, MAX(departure) last, group_concat(DISTINCT source) through FROM visits GROUP BY guest_id)
      SELECT g.*, COALESCE(c.stays,0) stays, c.last, c.through FROM guests g LEFT JOIN counts c ON c.guest_id=g.id
      WHERE ${WHERE[show]} AND lower(g.name||' '||g.email||' '||g.other_emails||' '||g.phone||' '||g.notes) LIKE ?1 ESCAPE '\\' ORDER BY c.last DESC NULLS LAST, g.name LIMIT ?2`)
    .bind(like, most).all<GuestRow>()).results;
}

export function clean(f: Record<string, string>): Omit<Guest, "id" | "created_at" | "mail_token" | "do_not_rent" | "do_not_rent_reason" | "do_not_rent_at"> {
  const name = oneLine(f.name, 120), email = (f.email ?? "").trim(), others = emailsOf({ email: "", other_emails: f.other_emails });
  if (!name) throw new Problem("Enter a name.");
  for (const e of [email, ...others]) if (e && !isEmail(e)) throw new Problem(`This email address doesn't look right: ${e.slice(0, 80)}.`);
  const marketing = f.marketing && f.marketing in MARKETING ? (f.marketing as Guest["marketing"]) : "unknown";
  return { name, email, phone: oneLine(f.phone, 40), other_emails: others.join("; ").slice(0, 1000), notes: (f.notes ?? "").trim().slice(0, 5000), marketing };
}

export async function save(db: D1Database, id: number | null, f: Record<string, string>): Promise<number> {
  const g = clean(f), v = [g.name, g.email, g.phone, g.other_emails, g.notes], before = id ? await db.prepare("SELECT marketing FROM guests WHERE id=?").bind(id).first<string>("marketing") : "unknown";
  if (id) await db.prepare("UPDATE guests SET name=?,email=?,phone=?,other_emails=?,notes=? WHERE id=?").bind(...v, id).run();
  else id = (await db.prepare("INSERT INTO guests(name,email,phone,other_emails,notes,created_at) VALUES (?,?,?,?,?,?) RETURNING id").bind(...v, now()).first<number>("id"))!;
  if (g.marketing !== before) await setMarketing(db, id, g.marketing, "Set by the owner");
  return id;
}

export async function setDoNotRent(db: D1Database, id: number, on: boolean, reason = ""): Promise<void> {
  if (on && !reason.trim()) throw new Problem("Write a short reason, so you remember it later.");
  await db.prepare("UPDATE guests SET do_not_rent=?, do_not_rent_reason=?, do_not_rent_at=? WHERE id=?").bind(Number(on), on ? reason.trim().slice(0, 500) : "", on ? now() : null, id).run();
}

export async function remove(db: D1Database, id: number): Promise<void> {
  if (await db.prepare("SELECT 1 x FROM bookings WHERE guest_id=? LIMIT 1").bind(id).first()) throw new Problem("This guest has a booking here, so they stay on the list.");
  await db.batch([db.prepare("DELETE FROM stays WHERE guest_id=?").bind(id), db.prepare("DELETE FROM consents WHERE guest_id=?").bind(id), db.prepare("DELETE FROM guests WHERE id=?").bind(id)]);
}

// ---------- CSV ----------

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [[]];
  let cell = "", quoted = false;
  const t = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (quoted) { if (ch !== '"') cell += ch; else if (t[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (ch === '"' && cell === "") quoted = true;
    else if (ch === "," || ch === "\n") { rows.at(-1)!.push(cell); cell = ""; if (ch === "\n") rows.push([]); }
    else cell += ch;
  }
  if (quoted) throw new Problem("The file ends inside a quoted cell, so part of it may be missing.");
  rows.at(-1)!.push(cell);
  return rows;
}
/** A cell starting with = or @ runs as a formula in a spreadsheet, so it gets a leading apostrophe. Phone numbers keep their plus sign. */
const csvCell = (v: string | number | null) => {
  let s = String(v ?? "");
  if (/^[=@\t-]/.test(s) || (/^\+/.test(s) && !/^\+[\d ().-]+$/.test(s))) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (rows: (string | number | null)[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

export const COLUMNS = ["name", "email", "phone", "other_emails", "opted_out", "source", "arrival", "departure", "reservation_id", "amount", "notes"] as const;
const SOURCES = ["vrbo", "airbnb", "direct", "other"];

export interface Imported { guests: number; stays: number; known: number; problems: string[] }
/** Adds what's missing. It never overwrites what the owner wrote and never touches a do-not-rent mark. */
export async function importCsv(db: D1Database, text: string): Promise<Imported> {
  const [head = [], ...rows] = parseCsv(text), cols = head.map((h) => h.trim().toLowerCase().replace(/ /g, "_"));
  if (!cols.includes("name")) throw new Problem(`The first line must name the columns: ${COLUMNS.join(", ")}.`);
  if (rows.length > 5000) throw new Problem("Import at most 5,000 rows at a time.");
  const [a, b] = await db.batch([db.prepare("SELECT * FROM guests"), db.prepare(`SELECT guest_id, source, arrival, departure, reservation_id FROM stays
      UNION ALL SELECT guest_id, 'direct', arrival, departure, '' FROM bookings WHERE status='confirmed' AND guest_id IS NOT NULL`)]);
  type G = Guest & { changed?: boolean; fresh?: boolean };
  const all = a!.results as unknown as G[], people = new Directory<G>(all), stays: (PastStay & { guest_id: number })[] = [], out: Imported = { guests: 0, stays: 0, known: 0, problems: [] };
  const keys = (s: { guest_id: number; source: string; arrival: Day; departure: Day; reservation_id: string }) =>
    [`${s.guest_id} ${s.source} ${s.arrival} ${s.departure}`, ...(s.reservation_id ? [`${s.source} ${s.reservation_id}`] : [])];
  const seen = new Set((b!.results as unknown as Parameters<typeof keys>[0][]).flatMap(keys));
  let next = Math.max(0, ...all.map((g) => g.id)) + 1;
  const date = (v: string, label: string) => { // spreadsheets rewrite 2026-08-27 as 8/27/2026
    const m = /^(\d{1,2})\/(\d{1,2})\/(20\d\d)$/.exec(v), iso = m ? `${m[3]}-${m[1]!.padStart(2, "0")}-${m[2]!.padStart(2, "0")}` : v;
    if (!isDay(iso)) throw new Problem(`${label} isn't a date like 2026-08-27`);
    return iso;
  };
  rows.forEach((r, i) => {
    const v = Object.fromEntries(cols.map((k, n) => [k, (r[n] ?? "").trim().replace(/^'(?=[=@+\t-])/, "")])) as Record<string, string>;
    if (!Object.values(v).some(Boolean)) return;
    try {
      const c = clean({ ...v, notes: "", marketing: /^(yes|y|true|1)$/i.test(v.opted_out ?? "") ? "opted_out" : "unknown" });
      let stay: PastStay | null = null;
      if (v.arrival || v.departure) {
        const arrival = date(v.arrival ?? "", "arrival"), departure = date(v.departure ?? "", "departure"), source = (v.source || "other").toLowerCase();
        if (daysBetween(arrival, departure) < 1) throw new Problem("departure must be after arrival");
        if (!SOURCES.includes(source)) throw new Problem(`source must be ${SOURCES.join(", ")}`);
        stay = { source, arrival, departure, reservation_id: oneLine(v.reservation_id, 60), cents: v.amount ? cents(v.amount, "amount") : null, notes: (v.notes ?? "").slice(0, 2000) };
      }
      let g = people.find(c);
      if (!g) {
        g = { ...c, id: next++, do_not_rent: 0, do_not_rent_reason: "", do_not_rent_at: null, created_at: now(), mail_token: "", fresh: true };
        all.push(g); out.guests++;
      } else {
        const others = [...new Set([...emailsOf({ email: "", other_emails: g.other_emails }), ...emailsOf(c)])].filter((e) => e !== (g!.email || c.email).toLowerCase()).join("; ");
        const merged = { email: g.email || c.email, phone: g.phone || c.phone, other_emails: others, marketing: c.marketing === "opted_out" ? c.marketing : g.marketing };
        if ((Object.keys(merged) as (keyof typeof merged)[]).some((k) => merged[k] !== g![k])) { Object.assign(g, merged); g.changed = true; }
      }
      if (!stay && v.notes && !g.notes) { g.notes = v.notes.slice(0, 5000); g.changed = true; }
      people.add(g);
      if (!stay) return;
      const s = { ...stay, guest_id: g.id }, ks = keys(s);
      if (ks.some((k) => seen.has(k))) { out.known++; return; }
      ks.forEach((k) => seen.add(k)); stays.push(s); out.stays++;
    } catch (e) {
      if (!(e instanceof Problem)) throw e;
      out.problems.push(`Row ${i + 2}: ${e.message.replace(/\.$/, "")}.`);
    }
  });
  // One statement for many rows, because D1 limits how many statements a request may run.
  const get = (...k: string[]) => k.map((x) => `json_extract(value,'$.${x}')`).join();
  await db.batch([
    db.prepare(`INSERT INTO guests(id,name,email,phone,other_emails,notes,marketing,created_at) SELECT ${get("id", "name", "email", "phone", "other_emails", "notes", "marketing", "created_at")} FROM json_each(?)`).bind(JSON.stringify(all.filter((g) => g.fresh))),
    db.prepare(`UPDATE guests SET email=j.email, phone=j.phone, other_emails=j.other_emails, notes=j.notes, marketing=j.marketing FROM
      (SELECT json_extract(value,'$.id') id, json_extract(value,'$.email') email, json_extract(value,'$.phone') phone, json_extract(value,'$.other_emails') other_emails, json_extract(value,'$.notes') notes, json_extract(value,'$.marketing') marketing FROM json_each(?)) j
      WHERE guests.id=j.id`).bind(JSON.stringify(all.filter((g) => g.changed && !g.fresh))),
    db.prepare(`INSERT INTO stays(guest_id,source,arrival,departure,reservation_id,cents,notes) SELECT ${get("guest_id", "source", "arrival", "departure", "reservation_id", "cents", "notes")} FROM json_each(?)`).bind(JSON.stringify(stays)),
  ]);
  return out;
}

/** The whole list in the import format, one row per stay, with the do-not-rent marks added. */
export async function exportCsv(db: D1Database): Promise<string> {
  const { results } = await db.prepare(`SELECT g.*, v.* FROM guests g LEFT JOIN (
      SELECT guest_id, source, arrival, departure, reservation_id, cents, notes stay_notes FROM stays UNION ALL
      SELECT guest_id, 'direct', arrival, departure, '', rent_cents+cleaning_cents, '' FROM bookings WHERE status='confirmed') v ON v.guest_id=g.id ORDER BY g.name, g.id, v.arrival`).all<Guest & { source: string | null; arrival: Day; departure: Day; reservation_id: string; cents: number | null; stay_notes: string }>();
  return csv([[...COLUMNS, "do_not_rent", "do_not_rent_reason", "guest_notes"], ...results.map((g) => [g.name, g.email, g.phone, g.other_emails, g.marketing === "opted_out" ? "yes" : "",
    g.source, g.arrival, g.departure, g.reservation_id, g.cents === null ? "" : (g.cents / 100).toFixed(2), g.source ? g.stay_notes : g.notes, g.do_not_rent ? "yes" : "", g.do_not_rent_reason, g.notes])]);
}
/** People who haven't said no and aren't marked do-not-rent, with a private link each can use to stop. */
export async function mailingCsv(db: D1Database, site: string): Promise<string> {
  await db.prepare("UPDATE guests SET mail_token=lower(hex(randomblob(20))) WHERE mail_token=''").run();
  return csv([["name", "email", "said_yes", "last_stay", "stays", "booked_through", "stop_link"],
    ...(await list(db, "mail", "", 100_000)).map((g) => [g.name, g.email, g.marketing === "yes" ? "yes" : "", g.last, g.stays, g.through, `${site}/mail/${g.mail_token}`])]);
}
