/** Booking life cycle: requested -> approved (dates held) -> signed -> confirmed. */
import { HOLDING, isFree, snapshot } from "./calendar";
import { P } from "./property";
import { nightlyRate, seasonFor, type Settings } from "./settings";
import { addDays, daysBetween, esc, inHours, longDate, money, nights, now, Problem, sha256, today, token, type Day } from "./util";

export type Status = "requested" | "approved" | "signed" | "confirmed" | "declined" | "cancelled" | "expired";
export interface Booking {
  id: number; token: string; guest_id: number | null; status: Status; name: string; email: string; phone: string; arrival: Day; departure: Day;
  adults: number; children: number; pets: string; message: string; marketing_ok: number;
  rent_cents: number; cleaning_cents: number; security_cents: number; deposit_cents: number;
  hold_expires: string | null; registered_guests: string; agreement_html: string | null; agreement_sha: string | null;
  signed_name: string | null; signed_at: string | null; signed_ip: string | null;
  owner_signed_name: string | null; owner_signed_at: string | null; id_checked: number; created_at: string;
}

/** The owner may agree to a shorter or longer stay than the site offers. */
export function quote(s: Settings, a: Day, d: Day, byOwner = false) {
  const n = daysBetween(a, d);
  if (n < 1) throw new Problem("Departure must be after arrival.");
  if (n > (byOwner ? 365 : 60)) throw new Problem("Please contact us about stays longer than 60 nights.");
  const need = seasonFor(s.seasons, a)!.min_nights;
  if (n < need && !byOwner) throw new Problem(`The minimum stay for those dates is ${need} nights.`);
  const rent = nights(a, d).reduce((t, x) => t + nightlyRate(s.seasons, x) * 100, 0), cleaning = s.cleaning_dollars * 100;
  return { nights: n, rent, cleaning, total: rent + cleaning };
}

/** The tax contained in a tax-inclusive total. */
export const taxInside = (s: Settings, total: number) => Math.round((total * s.tax_rate_percent) / (100 + s.tax_rate_percent));
export const subtotal = (b: Booking) => b.rent_cents + b.cleaning_cents;
export const totalDue = (b: Booking) => subtotal(b) + b.security_cents;
export const balanceDue = (s: Settings, b: Booking): Day => [addDays(b.arrival, -s.balance_days), today()].sort()[1]!;

const audit = (db: D1Database, id: number, what: string) => db.prepare("INSERT INTO audit(booking_id, at, what) VALUES (?,?,?)").bind(id, now(), what);
export const paid = async (db: D1Database, id: number) =>
  (await db.prepare("SELECT COALESCE(SUM(cents),0) t FROM payments WHERE booking_id=?").bind(id).first<number>("t"))!;
export async function getBooking(db: D1Database, id: number): Promise<Booking> {
  const b = await db.prepare("SELECT * FROM bookings WHERE id=?").bind(id).first<Booking>();
  if (!b) throw new Problem("Booking not found.");
  return b;
}

export interface Ask { name: string; email: string; phone: string; arrival: Day; departure: Day; adults: number; children: number; pets: string; message: string; marketing_ok: boolean }
export async function request(db: D1Database, s: Settings, r: Ask, by?: { guest_id: number | null }): Promise<Booking> {
  if (r.arrival < today()) throw new Problem("Arrival can't be in the past.");
  if (r.arrival > addDays(today(), 550)) throw new Problem("We aren't taking bookings that far ahead yet.");
  if (!(Number.isInteger(r.adults) && Number.isInteger(r.children) && r.adults >= 1 && r.children >= 0 && r.adults + r.children <= s.max_overnight))
    throw new Problem(`The house sleeps up to ${s.max_overnight} overnight guests, with at least one adult.`);
  const q = quote(s, r.arrival, r.departure, Boolean(by));
  if (!isFree(await snapshot(db), r.arrival, r.departure)) throw new Problem("Some of those nights are already taken. Please pick other dates.");
  const b = (await db.prepare(`INSERT INTO bookings(token,status,name,email,phone,arrival,departure,adults,children,pets,message,marketing_ok,
      rent_cents,cleaning_cents,security_cents,deposit_cents,created_at,guest_id) VALUES (?,'requested',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`)
    .bind(token(), r.name, r.email, r.phone, r.arrival, r.departure, r.adults, r.children, r.pets, r.message, Number(r.marketing_ok),
      q.rent, q.cleaning, s.security_dollars * 100, Math.floor((q.total * s.deposit_percent) / 100), now(), by?.guest_id ?? null).first<Booking>())!;
  await audit(db, b.id, by ? "Owner started this booking" : "Guest sent a booking request").run();
  return b;
}

export interface Amounts { rent: number; cleaning: number; security: number; deposit: number }
export async function approve(db: D1Database, s: Settings, id: number, m: Amounts, unrefreshed: string[], override: boolean): Promise<Booking> {
  if (m.rent === 0 || m.deposit > m.rent + m.cleaning) throw new Problem("Check the amounts: rent must be above zero and the deposit can't exceed rent plus cleaning.");
  if (unrefreshed.length && !override)
    throw new Problem(`Couldn't refresh ${unrefreshed.join(" and ")} just now, so a new booking there could be missed. Try again, or check that calendar yourself and tick the box to approve anyway.`);
  const b = await getBooking(db, id);
  if (!["requested", "expired"].includes(b.status)) throw new Problem(`This booking is already ${b.status}.`);
  if (b.arrival < today()) throw new Problem("The arrival date has passed.");
  if (!isFree(await snapshot(db), b.arrival, b.departure, id)) throw new Problem("Those nights are now taken on another calendar.");
  const expires = inHours(24 * s.hold_days);
  // The overlap test and the hold are one statement, so two approvals can't both win the same night.
  const held = await db.prepare(`UPDATE bookings SET status='approved', rent_cents=?1, cleaning_cents=?2, security_cents=?3, deposit_cents=?4, hold_expires=?5
      WHERE id=?6 AND status IN ('requested','expired')
      AND NOT EXISTS (SELECT 1 FROM bookings o WHERE o.id<>?6 AND o.status IN ${HOLDING} AND o.arrival < bookings.departure AND o.departure > bookings.arrival)
      AND NOT EXISTS (SELECT 1 FROM blocks k WHERE k.start < bookings.departure AND k.end > bookings.arrival) RETURNING *`)
    .bind(m.rent, m.cleaning, m.security, m.deposit, expires, id).first<Booking>();
  if (!held) throw new Problem("Those nights were just taken by another booking.");
  await audit(db, id, `Approved at ${money(m.rent + m.cleaning)}; dates held until ${expires.slice(0, 10)}${unrefreshed.length ? " (without a fresh calendar check)" : ""}`).run();
  return held;
}

/** Values go in after Markdown was built, and are escaped, so guest text can't add markup. */
export function agreementHtml(s: Settings, b: Booking): string {
  const v: Record<string, unknown> = {
    ...s, guest_name: b.name, arrival: longDate(b.arrival), departure: longDate(b.departure), nights: daysBetween(b.arrival, b.departure),
    rent: money(b.rent_cents), cleaning: money(b.cleaning_cents), security: money(b.security_cents), subtotal: money(subtotal(b)),
    total: money(totalDue(b)), deposit: money(b.deposit_cents), balance: money(totalDue(b) - b.deposit_cents), balance_due: longDate(balanceDue(s, b)),
  };
  return P.agreement.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => esc(v[k] ?? ""));
}

const squash = (x: string) => x.trim().toLowerCase().replace(/\s+/g, " ");
export async function sign(db: D1Database, s: Settings, b: Booking, f: { signed_name: string; guests: string; sha: string; ip: string }): Promise<void> {
  if (b.status !== "approved") throw new Problem("This agreement isn't open for signing.");
  if (b.hold_expires! < now()) throw new Problem("The hold on these dates has ended. Please contact us.");
  const html = agreementHtml(s, b);
  if ((await sha256(html)) !== f.sha) throw new Problem("The agreement changed while you were reading. Please read it again and sign.");
  if (squash(f.signed_name) !== squash(b.name)) throw new Problem(`Type your full name as it appears in the agreement: ${b.name}.`);
  const names = f.guests.split("\n").map((x) => x.trim()).filter(Boolean);
  if (!names.length) throw new Problem("List everyone who will stay overnight, one name per line.");
  if (names.length > s.max_overnight) throw new Problem(`The agreement allows ${s.max_overnight} overnight guests.`);
  // Signing restarts the hold, so a mailed check has time to arrive.
  const r = await db.prepare(`UPDATE bookings SET status='signed', signed_name=?, signed_at=?, signed_ip=?, registered_guests=?, agreement_html=?, agreement_sha=?,
      hold_expires=MAX(hold_expires, ?)
      WHERE id=? AND status='approved' AND hold_expires=?`).bind(f.signed_name.trim(), now(), f.ip, names.join("\n"), html, f.sha, inHours(24 * s.hold_days), b.id, b.hold_expires).run();
  if (!r.meta.changes) throw new Problem("This agreement isn't open for signing.");
  await audit(db, b.id, `Agreement signed by ${f.signed_name.trim()}`).run();
}

/** Confirmed means signed by both sides and the reservation deposit received. Returns true when that just became so. */
async function confirmIfReady(db: D1Database, id: number): Promise<boolean> {
  const r = await db.prepare(`UPDATE bookings SET status='confirmed', hold_expires=NULL WHERE id=? AND status='signed' AND owner_signed_at IS NOT NULL
      AND deposit_cents <= (SELECT COALESCE(SUM(cents),0) FROM payments WHERE booking_id=bookings.id)`).bind(id).run();
  if (r.meta.changes) await audit(db, id, "Confirmed").run();
  return r.meta.changes > 0;
}

export async function countersign(db: D1Database, s: Settings, id: number): Promise<boolean> {
  const r = await db.prepare("UPDATE bookings SET owner_signed_name=?, owner_signed_at=? WHERE id=? AND status='signed' AND owner_signed_at IS NULL").bind(s.owner_name, now(), id).run();
  if (!r.meta.changes) throw new Problem("Nothing to countersign.");
  await audit(db, id, "Owner countersigned").run();
  return confirmIfReady(db, id);
}

export async function addPayment(db: D1Database, id: number, c: number, method: string, reference: string, on: Day): Promise<boolean> {
  const b = await getBooking(db, id);
  if (!c) throw new Problem("Enter an amount.");
  if (c > 0 && !["approved", "signed", "confirmed"].includes(b.status)) throw new Problem(`This booking is ${b.status}, so it can't take a payment.`);
  await db.batch([
    db.prepare("INSERT INTO payments(booking_id,cents,method,reference,received_on) VALUES (?,?,?,?,?)").bind(id, c, method, reference, on),
    audit(db, id, `${c < 0 ? "Refund" : "Payment"} of ${money(Math.abs(c))} recorded (${method})`),
  ]);
  return confirmIfReady(db, id);
}

/**
 * Applies the cancellation steps in property.toml, which must match the agreement text.
 * When a step refunds nothing, the cleaning fee still comes back because no cleaning happened.
 */
export function refundDue(b: Booking, got: number, on: Day = today()): number {
  const days = daysBetween(on, b.arrival), pct = P.cancellation.find((c) => days >= c.days)?.refund_percent ?? 0;
  const kept = pct >= 100 ? 0 : Math.min(Math.floor((subtotal(b) * (100 - pct)) / 100), b.rent_cents);
  return Math.max(got - kept, 0);
}

export async function close(db: D1Database, id: number, to: "declined" | "cancelled"): Promise<void> {
  const from = to === "declined" ? "('requested')" : HOLDING;
  const r = await db.prepare(`UPDATE bookings SET status=?, hold_expires=NULL WHERE id=? AND status IN ${from}`).bind(to, id).run();
  if (!r.meta.changes) throw new Problem(`This booking is ${(await getBooking(db, id)).status}.`);
  await audit(db, id, to === "declined" ? "Declined" : "Cancelled; dates released").run();
}

/** Releases unpaid holds. A booking with money recorded is never released automatically. */
export async function expireHolds(db: D1Database): Promise<number[]> {
  const { results } = await db.prepare(`UPDATE bookings SET status='expired', hold_expires=NULL, signed_name=NULL, signed_at=NULL, signed_ip=NULL,
      owner_signed_name=NULL, owner_signed_at=NULL, agreement_html=NULL, agreement_sha=NULL
      WHERE status IN ('approved','signed') AND hold_expires < ?
      AND COALESCE((SELECT SUM(cents) FROM payments WHERE booking_id=bookings.id),0) <= 0 RETURNING id`).bind(now()).all<{ id: number }>();
  if (results.length) await db.batch(results.map((r) => audit(db, r.id, "Hold ended without signature and deposit; dates released")));
  return results.map((r) => r.id);
}
