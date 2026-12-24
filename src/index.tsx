import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, getSignedCookie, setCookie, setSignedCookie } from "hono/cookie";
import { raw } from "hono/html";
import { HTTPException } from "hono/http-exception";
import type { Child } from "hono/jsx";
import * as book from "./bookings";
import { CHANNELS, conflicts, exportIcs, isFree, LABEL, occupied, snapshot, syncAll, taken, type Channel, type Snapshot } from "./calendar";
import { captchaOn, captchaTesting, checkHuman } from "./captcha";
import * as crm from "./guests";
import * as mail from "./mail";
import { NEEDS_YOU } from "./mail/sort";
import { P } from "./property";
import { loadSettings, missing, saveSettings, type Settings } from "./settings";
import { addDays, cents, day, daysBetween, inHours, longDate, money, now, Problem, ranges, same, sha256, today, type Env } from "./util";
import { Login, Notice, type Cell, type Flash } from "./views/layout";
import * as own from "./views/owner";
import { GuestPage, Guests, ImportPage, NewBooking } from "./views/guests";
import { Home, MailPage, Stay, type Form, type Month } from "./views/public";

type C = Context<{ Bindings: Env }>;
const app = new Hono<{ Bindings: Env }>();
const html = (c: C, view: Child, status: 200 | 400 | 403 | 404 | 429 | 500 = 200) => c.html(<>{raw("<!DOCTYPE html>")}{view}</>, status);
const https = (c: C) => new URL(c.req.url).protocol === "https:";
const origin = (c: C) => new URL(c.req.url).origin;
const ip = (c: C) => c.req.header("CF-Connecting-IP") ?? "local";

// ---------- safety ----------

app.use(async (c, next) => {
  if (!c.env.ADMIN_PASSWORD || c.env.ADMIN_PASSWORD.length < 12)
    return html(c, <Notice title="One step left" text="Set the ADMIN_PASSWORD secret to at least 12 characters, then reload this page." />, 500);
  // Forms only work from our own pages.
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("Origin") !== origin(c)) throw new HTTPException(403, { message: "This form has to be sent from our own page. Go back, reload it and try again." });
  await next();
  c.header("Content-Security-Policy", "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "same-origin"); // guest links carry a secret token
  c.header("Cache-Control", "no-store");
  if (https(c)) c.header("Strict-Transport-Security", "max-age=31536000");
});

app.onError((e, c) => {
  if (e instanceof HTTPException) return html(c, <Notice title="Something went wrong" text={e.message} />, e.status as 403 | 404 | 429);
  console.error(e);
  return html(c, <Notice title="Something went wrong" text="That didn't work. Please try again in a minute." />, 500);
});
app.notFound((c) => html(c, <Notice title="Page not found" text="Check the link and try again." />, 404));

async function limit(db: D1Database, key: string, most: number, hours: number) {
  const k = await sha256(key); // no need to keep visitors' addresses readable
  const n = (await db.prepare("SELECT COUNT(*) n FROM attempts WHERE key=? AND at>=?").bind(k, inHours(-hours)).first<number>("n"))!;
  if (n >= most) throw new HTTPException(429, { message: "Too many tries. Please wait a while and try again." });
  await db.prepare("INSERT INTO attempts VALUES (?,?)").bind(k, now()).run();
}

const fields = async (c: C): Promise<Form> => Object.fromEntries(Object.entries(await c.req.parseBody()).map(([k, v]) => [k, String(v).slice(0, 12_000)]));
const flash = (c: C, text: string, bad = false) => setCookie(c, "flash", JSON.stringify({ text, bad }), { path: "/", httpOnly: true, sameSite: "Lax", secure: https(c), maxAge: 60 });
function takeFlash(c: C): Flash {
  const v = getCookie(c, "flash");
  if (!v) return null;
  deleteCookie(c, "flash", { path: "/", secure: https(c) });
  try { return JSON.parse(v); } catch { return null; }
}

// Changing the password signs every device out.
const sessionKey = (c: C) => sha256("owner session:" + c.env.ADMIN_PASSWORD);
async function signedIn(c: C) {
  const v = await getSignedCookie(c, await sessionKey(c), "owner");
  return Boolean(v) && Number(v) > Date.now();
}

// ---------- public pages ----------

function monthGrids(snap: Snapshot, count = 12): Month[] {
  const t = taken(occupied(snap)), now = today(), out: Month[] = [];
  let y = Number(now.slice(0, 4)), m = Number(now.slice(5, 7));
  for (let i = 0; i < count; i++) {
    const first = `${y}-${String(m).padStart(2, "0")}-01`;
    [y, m] = m === 12 ? [y + 1, 1] : [y, m + 1];
    const size = daysBetween(first, `${y}-${String(m).padStart(2, "0")}-01`);
    const cells: (Cell | null)[] = Array(new Date(first).getUTCDay()).fill(null);
    for (let n = 1; n <= size; n++) { const iso = first.slice(0, 8) + String(n).padStart(2, "0"); cells.push({ n, iso, taken: t.has(iso), past: iso < now }); }
    out.push({ title: longDate(first).replace(" 1,", ""), weeks: Array.from({ length: Math.ceil(cells.length / 7) }, (_, w) => cells.slice(w * 7, w * 7 + 7)) });
  }
  return out;
}

async function home(c: C, form: Form, error?: string, join: { form: Form; error?: string } = { form: {} }) {
  const [s, snap] = await Promise.all([loadSettings(c.env.DB), snapshot(c.env.DB)]);
  return html(c, <Home s={s} months={monthGrids(snap)} open={!missing(s).length} form={form} error={error} join={join} siteKey={captchaOn(c.env) ? c.env.TURNSTILE_SITE_KEY : undefined} />, error || join.error ? 400 : 200);
}
app.get("/", (c) => home(c, { arrival: c.req.query("arrival") ?? "", departure: c.req.query("departure") ?? "" }));

app.get("/quote", async (c) => {
  try {
    const a = day(c.req.query("arrival") ?? "", "Arrival"), d = day(c.req.query("departure") ?? "", "Departure");
    const s = await loadSettings(c.env.DB), q = book.quote(s, a, d);
    if (a < today() || !isFree(await snapshot(c.env.DB), a, d)) throw new Problem("Some of those nights are already taken.");
    return c.json({ nights: q.nights, rent: money(q.rent), cleaning: money(q.cleaning), total: money(q.total) });
  } catch (e) {
    if (e instanceof Problem) return c.json({ error: e.message });
    throw e;
  }
});

async function tellOwner(c: C, subject: string, body: string, bookingId: number) {
  if (c.env.GMAIL_ADDRESS) await mail.queue(c.env, { to: c.env.GMAIL_ADDRESS, subject, body, bookingId });
}

/** Who wants to stay and when, from either booking form. */
function readAsk(f: Form): book.Ask {
  const name = crm.oneLine(f.name, 120), email = (f.email ?? "").trim();
  if (!name.includes(" ")) throw new Problem("Enter the full legal name. It goes in the agreement.");
  if (!crm.isEmail(email)) throw new Problem("Check the email address.");
  return { name, email, phone: (f.phone ?? "").trim().slice(0, 40), arrival: day(f.arrival ?? "", "Arrival"), departure: day(f.departure ?? "", "Departure"),
    adults: Number(f.adults), children: Number(f.children), pets: (f.pets ?? "").trim().slice(0, 200), message: (f.message ?? "").trim().slice(0, 3000), marketing_ok: f.marketing_ok === "1" };
}

app.post("/request", async (c) => {
  const f = await fields(c), s = await loadSettings(c.env.DB);
  try {
    if (missing(s).length || f.website) throw new Problem("Online requests aren't open yet. Please email us instead."); // 'website' is hidden; only bots fill it in
    const ask = readAsk(f);
    await limit(c.env.DB, `request:${ip(c)}`, 5, 1);
    await checkHuman(c.env, f["cf-turnstile-response"], ip(c));
    const b = await book.request(c.env.DB, s, ask);
    await tellOwner(c, `Booking request: ${b.name}, ${b.arrival} to ${b.departure}`,
      `${b.name} asked for ${longDate(b.arrival)} to ${longDate(b.departure)}.\n\nAnswer it here: ${origin(c)}/owner/bookings/${b.id}`, b.id);
    return c.redirect(`/stay/${b.token}`, 303);
  } catch (e) {
    if (e instanceof Problem) return home(c, f, e.message);
    throw e;
  }
});

app.post("/join", async (c) => {
  const f = await fields(c), db = c.env.DB, name = crm.oneLine(f.name, 120), email = (f.email ?? "").trim();
  try {
    if (f.website) throw new Problem("That didn't work. Please email us instead.");
    if (!name) throw new Problem("Enter your name.");
    if (!crm.isEmail(email)) throw new Problem("Check the email address.");
    if (!f.agree) throw new Problem("Tick the box to say yes to our emails.");
    await limit(db, `join:${ip(c)}`, 5, 1);
    await checkHuman(c.env, f["cf-turnstile-response"], ip(c));
  } catch (e) {
    if (e instanceof Problem) return home(c, {}, undefined, { form: f, error: e.message });
    throw e;
  }
  // The answer is the same whether or not we know the address. Two emails a day at most, so nobody can flood someone else.
  const sent = await limit(db, `join:${email.toLowerCase()}`, 2, 24).then(() => true, (e) => { if (e instanceof HTTPException) return false; throw e; });
  if (sent) {
    const link = `${origin(c)}/mail/${await crm.signUp(db, name, email)}`;
    // The name isn't repeated here, because anyone can type anything into the form.
    await mail.queue(c.env, { to: email, subject: `Confirm your place on the ${P.name} mailing list`,
      body: `Someone, hopefully you, asked for occasional emails about open dates and offers at ${P.name}.\n\nTo confirm, open this page and press the button:\n${link}\n\nIf it wasn't you, ignore this message and you won't hear from us again.` });
  }
  return html(c, <Notice title="Nearly done" text="Look for an email from us with a link to confirm. You're not on the list until you do." />);
});

app.get("/mail/:token", async (c) => {
  const m = await crm.mailPreference(c.env.DB, c.req.param("token"));
  return m ? html(c, <MailPage s={await loadSettings(c.env.DB)} m={m} flash={takeFlash(c)} />) : c.notFound();
});
app.post("/mail/:token", async (c) => {
  const t = c.req.param("token"), on = (await fields(c)).on === "1";
  if (!(await crm.mailPreference(c.env.DB, t))) return c.notFound();
  const next = await crm.choose(c.env.DB, t, on);
  flash(c, on ? "You're on the list. Thank you." : "Done. We won't send you any more offers.");
  return c.redirect(`/mail/${next}`, 303);
});

async function byToken(c: C): Promise<book.Booking> {
  const b = await c.env.DB.prepare("SELECT * FROM bookings WHERE token=?").bind(c.req.param("token")!).first<book.Booking>();
  if (!b) throw new HTTPException(404, { message: "We can't find that booking. Check the link we sent you." });
  return b;
}
async function stay(c: C, b: book.Booking, error?: string, form: Form = {}) {
  const s = await loadSettings(c.env.DB), live = b.status === "approved" ? book.agreementHtml(s, b) : null;
  return html(c, <Stay s={s} b={b} paid={await book.paid(c.env.DB, b.id)} agreement={live ?? b.agreement_html} sha={live ? await sha256(live) : b.agreement_sha} flash={takeFlash(c)} error={error} form={form} />, error ? 400 : 200);
}
app.get("/stay/:token", async (c) => stay(c, await byToken(c)));
app.post("/stay/:token/sign", async (c) => {
  const b = await byToken(c), f = await fields(c), s = await loadSettings(c.env.DB);
  try {
    if (!f.agree) throw new Problem("Tick the box to confirm you agree.");
    await book.sign(c.env.DB, s, b, { signed_name: (f.signed_name ?? "").slice(0, 120), guests: (f.guests ?? "").slice(0, 3000), sha: f.sha ?? "", ip: ip(c) });
  } catch (e) {
    if (e instanceof Problem) return stay(c, b, e.message, f);
    throw e;
  }
  await tellOwner(c, `Agreement signed: ${b.name}, ${b.arrival}`, `${b.name} signed. Countersign here: ${origin(c)}/owner/bookings/${b.id}`, b.id);
  flash(c, "Thank you. Your agreement is signed.");
  return c.redirect(`/stay/${b.token}`, 303);
});

app.get("/calendar/:channel/:file", async (c) => {
  const s = await loadSettings(c.env.DB), ch = c.req.param("channel") as Channel;
  if (!CHANNELS.includes(ch) || !(await same(c.req.param("file"), s.feed_token + ".ics"))) return c.notFound();
  return c.body(await exportIcs(c.env.DB, ch), 200, { "Content-Type": "text/calendar; charset=utf-8" });
});

// ---------- owner pages ----------

app.get("/owner/login", (c) => html(c, <Login flash={takeFlash(c)} />));
app.post("/owner/login", async (c) => {
  await limit(c.env.DB, `login:${ip(c)}`, 8, 0.25);
  if (!(await same((await fields(c)).password ?? "", c.env.ADMIN_PASSWORD))) {
    flash(c, "That password isn't right.", true);
    return c.redirect("/owner/login", 303);
  }
  const maxAge = 14 * 86400;
  await setSignedCookie(c, "owner", String(Date.now() + maxAge * 1000), await sessionKey(c), { path: "/", httpOnly: true, sameSite: "Lax", secure: https(c), maxAge });
  return c.redirect("/owner", 303);
});
app.use("/owner/*", async (c, next) => { if (!(await signedIn(c))) return c.redirect("/owner/login", 303); await next(); });
app.post("/owner/logout", (c) => { deleteCookie(c, "owner", { path: "/", secure: https(c) }); return c.redirect("/owner/login", 303); });

const feeds = (c: C, s: Settings, snap: Snapshot): own.Feed[] => snap.channels.map((r) => ({
  name: r.name, set: Boolean(s[`${r.name}_url`]), stale: (r.last_ok ?? "") < inHours(-2), last_ok: r.last_ok, error: r.error, link: `${origin(c)}/calendar/${r.name}/${s.feed_token}.ics` }));
const marks = NEEDS_YOU.map((x) => `'${x}'`).join();

app.get("/owner", async (c) => {
  const db = c.env.DB, [s, snap] = await Promise.all([loadSettings(db), snapshot(db)]);
  const [todo, count] = await db.batch([
    db.prepare("SELECT * FROM bookings WHERE status IN ('requested','signed') ORDER BY arrival"),
    db.prepare(`SELECT (SELECT COUNT(*) FROM messages WHERE handled=0 AND category IN (${marks})) emails, (SELECT COUNT(*) FROM outbox WHERE status<>'sent') waiting`)]);
  const name = (src: string) => src in LABEL ? LABEL[src as Channel] : snap.stays.find((b) => `direct:${b.id}` === src)?.name ?? src;
  const stays = [...occupied(snap)].flatMap(([src, ns]) => ranges([...ns.keys()].filter((n) => n >= today())).map(([start, end]) => {
    const [kind, id] = src.split(":") as [string, string?];
    return { start, end, kind, label: ns.get(start)!, link: kind === "direct" ? `/owner/bookings/${id}` : undefined };
  })).sort((a, b) => a.start.localeCompare(b.start)).slice(0, 20);
  const n = count!.results[0] as { emails: number; waiting: number };
  return html(c, <own.Dashboard flash={takeFlash(c)} missing={missing(s)} clashes={conflicts(snap).map((x) => ({ ...x, who: x.sources.map(name).join(" and ") }))} feeds={feeds(c, s, snap)} todo={todo!.results as book.Booking[]} captcha={!captchaOn(c.env) ? "off" : captchaTesting(c.env) ? "testing" : "on"} emails={n.emails} waiting={n.waiting} stays={stays} />);
});

app.get("/owner/bookings", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT b.*, (SELECT COALESCE(SUM(cents),0) FROM payments WHERE booking_id=b.id) paid FROM bookings b ORDER BY arrival DESC LIMIT 500").all<book.Booking & { paid: number }>();
  return html(c, <own.Bookings flash={takeFlash(c)} rows={results} />);
});

async function newBooking(c: C, form: Form, error?: string) {
  const s = await loadSettings(c.env.DB), flags = await crm.flagged(c.env.DB, { name: form.name ?? "", email: form.email ?? "", phone: form.phone ?? "" });
  return html(c, <NewBooking form={form} flags={flags} most={s.max_overnight} error={error} />, error ? 400 : 200);
}
app.get("/owner/bookings/new", async (c) => {
  const g = await c.env.DB.prepare("SELECT * FROM guests WHERE id=?").bind(Number(c.req.query("guest")) || 0).first<crm.Guest>();
  return newBooking(c, g ? { guest: String(g.id), name: g.name, email: g.email, phone: g.phone } : {});
});
app.post("/owner/bookings/new", async (c) => {
  const db = c.env.DB, f = await fields(c);
  try {
    const guest_id = await db.prepare("SELECT id FROM guests WHERE id=?").bind(Number(f.guest) || 0).first<number>("id");
    const b = await book.request(db, await loadSettings(db), readAsk(f), { guest_id });
    flash(c, "Check the amounts below. Approving holds the dates and gets the contract ready.");
    return c.redirect(`/owner/bookings/${b.id}`, 303);
  } catch (e) {
    if (e instanceof Problem) return newBooking(c, f, e.message);
    throw e;
  }
});

const id = (c: C) => { const n = Number(c.req.param("id")); if (!Number.isSafeInteger(n) || n < 1) throw new HTTPException(404, { message: "Not found." }); return n; };
async function bookingPage(c: C, error?: string, askOverride = false, form?: Form) {
  const db = c.env.DB, n = id(c), [s, snap] = await Promise.all([loadSettings(db), snapshot(db)]);
  const b = await db.prepare("SELECT * FROM bookings WHERE id=?").bind(n).first<book.Booking>();
  if (!b) throw new HTTPException(404, { message: "Booking not found." });
  const [pay, audit, messages, outbox] = await db.batch([
    db.prepare("SELECT * FROM payments WHERE booking_id=? ORDER BY received_on, id").bind(n), db.prepare("SELECT * FROM audit WHERE booking_id=? ORDER BY id").bind(n),
    db.prepare("SELECT * FROM messages WHERE booking_id=? ORDER BY date DESC").bind(n), db.prepare("SELECT * FROM outbox WHERE booking_id=? AND to_addr=? ORDER BY id DESC").bind(n, b.email)]);
  const payments = pay!.results as own.BookingData["payments"], got = payments.reduce((t, x) => t + x.cents, 0);
  return html(c, <own.BookingPage s={s} b={b} paid={got} refund={book.refundDue(b, got)} free={isFree(snap, b.arrival, b.departure, n)} flash={takeFlash(c)} error={error} askOverride={askOverride} form={form} link={`${origin(c)}/stay/${b.token}`} flags={["requested", "expired"].includes(b.status) ? await crm.flagged(db, b) : []}
    payments={payments} audit={audit!.results as own.BookingData["audit"]} messages={messages!.results as mail.Message[]} outbox={outbox!.results as mail.Outgoing[]} />, error ? 400 : 200);
}
app.get("/owner/bookings/:id", (c) => bookingPage(c));

async function writeGuest(c: C, s: Settings, bid: number, kind: "approved" | "confirmed" | "declined" | "cancelled") {
  const b = await book.getBooking(c.env.DB, bid), link = `${origin(c)}/stay/${b.token}`, when = `${longDate(b.arrival)} to ${longDate(b.departure)}`, total = book.totalDue(b);
  const left = total - (await book.paid(c.env.DB, bid));
  const [subject, text] = {
    approved: ["your dates are held", `${when} is held for you until ${longDate(b.hold_expires ?? now())}.\n\nTo confirm, please read and sign the agreement here:\n${link}\n\nThen send the reservation deposit of ${money(b.deposit_cents)}. ${s.payment_instructions}\n\nThe total in the agreement is ${money(total)}. It's final once we've both signed.`],
    confirmed: ["your booking is confirmed", `${when} is confirmed.\n\n${left > 0 ? `The remaining ${money(left)} is due by ${longDate(book.balanceDue(s, b))}. ${s.payment_instructions}` : "Your stay is paid in full."}\n\nYour booking and signed agreement:\n${link}`],
    declined: ["your request", `Thank you for asking about ${when}. I'm sorry, we can't host you on those dates.`],
    cancelled: ["booking cancelled", `Your booking for ${when} is cancelled. We'll be in touch about any refund due.`],
  }[kind] as [string, string];
  await mail.queue(c.env, { to: b.email, subject: `${P.name}: ${subject}`, body: `Hi ${b.name.split(" ")[0]},\n\n${text}\n\n${s.owner_name}\n${s.contact_phone}`.trim(), bookingId: bid });
}

app.post("/owner/bookings/:id/:action", async (c) => {
  const db = c.env.DB, n = id(c), f = await fields(c), s = await loadSettings(db);
  let stale: Channel[] = [];
  try {
    switch (c.req.param("action")) {
      case "approve": {
        const m = { rent: cents(f.rent ?? "", "Rent"), cleaning: cents(f.cleaning ?? "", "Cleaning fee"), security: cents(f.security ?? "", "Security deposit"), deposit: cents(f.deposit ?? "", "Reservation deposit") };
        if (missing(s).length) throw new Problem(`Finish Settings first: ${missing(s).join(", ")}.`);
        if (!f.allow_guest && (await crm.flagged(db, await book.getBooking(db, n))).length) throw new Problem("You marked this guest as do not rent. To host them anyway, tick the box below.");
        stale = await syncAll(db, s);
        await crm.attach(db, await book.approve(db, s, n, m, stale.map((x) => LABEL[x]), Boolean(f.override)));
        await writeGuest(c, s, n, "approved");
        flash(c, "Dates held. If you list on Airbnb or VRBO, refresh the calendar there now to block them sooner.");
        break;
      }
      case "decline": await book.close(db, n, "declined"); await writeGuest(c, s, n, "declined"); flash(c, "Request declined."); break;
      case "cancel": await book.close(db, n, "cancelled"); await writeGuest(c, s, n, "cancelled"); flash(c, "Booking cancelled."); break;
      case "countersign": if (await book.countersign(db, s, n)) await writeGuest(c, s, n, "confirmed"); flash(c, "Countersigned."); break;
      case "payment": {
        const amount = cents(f.amount ?? "", "Amount") * (f.refund ? -1 : 1);
        if (await book.addPayment(db, n, amount, (f.method || "Check").slice(0, 40), (f.reference ?? "").trim().slice(0, 120), day(f.received_on ?? "", "Date"))) await writeGuest(c, s, n, "confirmed");
        flash(c, "Recorded.");
        break;
      }
      case "id-checked": await db.batch([db.prepare("UPDATE bookings SET id_checked=1 WHERE id=?").bind(n), db.prepare("INSERT INTO audit(booking_id,at,what) VALUES (?,?,'Guest ID checked')").bind(n, now())]); break;
      default: return c.notFound();
    }
  } catch (e) {
    if (e instanceof Problem) return bookingPage(c, e.message, stale.length > 0, f);
    throw e;
  }
  return c.redirect(`/owner/bookings/${n}`, 303);
});

app.get("/owner/guests", async (c) => {
  const q = c.req.query("q") ?? "", show = (c.req.query("show") ?? "all") as crm.Show;
  if (!Object.hasOwn(crm.SHOW, show)) return c.notFound();
  return html(c, <Guests flash={takeFlash(c)} q={q} show={show} rows={await crm.list(c.env.DB, show, q)} />);
});
const download = (c: C, name: string, text: string) => c.body("\uFEFF" + text, 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"` });
app.get("/owner/guests/export.csv", async (c) => download(c, "guests.csv", await crm.exportCsv(c.env.DB)));
app.get("/owner/guests/mailing.csv", async (c) => download(c, "mailing-list.csv", await crm.mailingCsv(c.env.DB, origin(c))));
app.get("/owner/guests/import", (c) => html(c, <ImportPage />));
app.post("/owner/guests/import", async (c) => {
  try {
    const file = (await c.req.parseBody()).file;
    if (!(file instanceof File) || !file.size) throw new Problem("Choose a CSV file.");
    if (file.size > 1e6) throw new Problem("That file is over 1 MB. Split it and import the parts.");
    return html(c, <ImportPage done={await crm.importCsv(c.env.DB, await file.text())} />);
  } catch (e) {
    if (e instanceof Problem) return html(c, <ImportPage error={e.message} />, 400);
    throw e;
  }
});
async function guestPage(c: C, n: number | null, error?: string, form?: Form) {
  if (!n) return html(c, <GuestPage flash={null} g={null} stays={[]} bookings={[]} consents={[]} error={error} form={form} />, error ? 400 : 200);
  const [g, stays, bookings, consents] = await c.env.DB.batch([c.env.DB.prepare("SELECT * FROM guests WHERE id=?").bind(n),
    c.env.DB.prepare("SELECT * FROM stays WHERE guest_id=? ORDER BY arrival DESC").bind(n), c.env.DB.prepare("SELECT * FROM bookings WHERE guest_id=? ORDER BY arrival DESC").bind(n),
    c.env.DB.prepare("SELECT * FROM consents WHERE guest_id=? ORDER BY id DESC").bind(n)]);
  if (!g!.results.length) throw new HTTPException(404, { message: "Guest not found." });
  return html(c, <GuestPage flash={takeFlash(c)} g={g!.results[0] as crm.Guest} stays={stays!.results as unknown as crm.PastStay[]} bookings={bookings!.results as book.Booking[]} consents={consents!.results as unknown as crm.Consent[]} error={error} form={form} />, error ? 400 : 200);
}
app.get("/owner/guests/new", (c) => guestPage(c, null));
app.get("/owner/guests/:id", (c) => guestPage(c, id(c)));
app.post("/owner/guests/:id/:action?", async (c) => {
  const db = c.env.DB, action = c.req.param("action"), n = c.req.param("id") === "new" && !action ? null : id(c), f = await fields(c);
  try {
    if (!action) { const saved = await crm.save(db, n, f); flash(c, "Saved."); return c.redirect(`/owner/guests/${saved}`, 303); }
    if (action === "do-not-rent") { await crm.setDoNotRent(db, n!, true, f.reason); flash(c, "Marked as do not rent."); }
    else if (action === "allow") { await crm.setDoNotRent(db, n!, false); flash(c, "This guest can book again."); }
    else if (action === "remove" && f.sure) { await crm.remove(db, n!); flash(c, "Guest deleted."); return c.redirect("/owner/guests", 303); }
    else return c.notFound();
  } catch (e) {
    if (e instanceof Problem) return guestPage(c, n, e.message, f);
    throw e;
  }
  return c.redirect(`/owner/guests/${n}`, 303);
});

app.get("/owner/calendar", async (c) => {
  const [s, snap] = await Promise.all([loadSettings(c.env.DB), snapshot(c.env.DB)]), who = new Map<string, string[]>();
  for (const [src, ns] of occupied(snap)) for (const n of ns.keys()) who.set(n, [...(who.get(n) ?? []), src.split(":")[0]!]);
  return html(c, <own.CalendarPage flash={takeFlash(c)} months={monthGrids(snap)} who={who} feeds={feeds(c, s, snap)} blocks={snap.blocks} />);
});
app.post("/owner/calendar/refresh", async (c) => {
  const bad = await syncAll(c.env.DB, await loadSettings(c.env.DB));
  flash(c, bad.length ? `Couldn't refresh ${bad.map((x) => LABEL[x]).join(" and ")}.` : "Calendars refreshed.", bad.length > 0);
  return c.redirect("/owner/calendar", 303);
});
app.post("/owner/calendar/block", async (c) => {
  const f = await fields(c);
  try {
    const a = day(f.start ?? "", "First night"), d = day(f.end ?? "", "Leaves on"), n = daysBetween(a, d);
    if (n < 1 || n > 400) throw new Problem("The end date must be after the first night, and within 400 days.");
    await c.env.DB.prepare("INSERT INTO blocks(start,end,reason) VALUES (?,?,?)").bind(a, d, (f.reason ?? "").trim().slice(0, 120)).run();
    flash(c, "Dates blocked.");
  } catch (e) { if (!(e instanceof Problem)) throw e; flash(c, e.message, true); }
  return c.redirect("/owner/calendar", 303);
});
app.post("/owner/calendar/unblock/:id", async (c) => {
  await c.env.DB.prepare("DELETE FROM blocks WHERE id=?").bind(id(c)).run();
  flash(c, "Dates opened.");
  return c.redirect("/owner/calendar", 303);
});

app.get("/owner/inbox", async (c) => {
  const db = c.env.DB, all = c.req.query("show") === "all", [s, snap] = await Promise.all([loadSettings(db), snapshot(db)]);
  const { results } = await db.prepare(`SELECT * FROM messages ${all ? "" : `WHERE handled=0 AND category IN (${marks})`} ORDER BY date DESC LIMIT 100`).all<mail.Message>();
  const error = await db.prepare("SELECT error FROM mailbox").first<string | null>("error");
  return html(c, <own.Inbox flash={takeFlash(c)} all={all} ready={mail.connected(c.env)} vrbo={mail.readsVrboMessages(c.env)} error={error} rows={results.map((m) => ({ ...m, advice: mail.advice(s, snap, m) }))} />);
});
app.post("/owner/inbox/refresh", async (c) => {
  if (!mail.connected(c.env)) flash(c, "Gmail isn't connected yet.", true);
  else { const n = await mail.fetchNew(c.env); flash(c, n === 1 ? "1 new message." : `${n} new messages.`); }
  return c.redirect("/owner/inbox", 303);
});
async function message(c: C) {
  const m = await c.env.DB.prepare("SELECT * FROM messages WHERE id=?").bind(id(c)).first<mail.Message>();
  if (!m) throw new HTTPException(404, { message: "Message not found." });
  return m;
}
app.get("/owner/inbox/:id", async (c) => {
  const [m, s, snap] = await Promise.all([message(c), loadSettings(c.env.DB), snapshot(c.env.DB)]);
  return html(c, <own.Email flash={takeFlash(c)} m={m} advice={mail.advice(s, snap, m)} draft={mail.draftReply(s, snap, m, origin(c))} sending={mail.sendingOn(c.env)} flags={await crm.flagged(c.env.DB, { name: m.from_name, email: m.from_addr, phone: "" })} />);
});
app.post("/owner/inbox/:id/done", async (c) => { await c.env.DB.prepare("UPDATE messages SET handled=1 WHERE id=?").bind(id(c)).run(); return c.redirect("/owner/inbox", 303); });
app.post("/owner/inbox/:id/reply", async (c) => {
  const m = await message(c), body = ((await fields(c)).body ?? "").trim();
  if (!body) { flash(c, "Write a reply first.", true); return c.redirect(`/owner/inbox/${m.id}`, 303); }
  const status = await mail.queue(c.env, { to: m.from_addr, subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`, body, bookingId: m.booking_id, inReplyTo: m.message_id });
  await c.env.DB.prepare("UPDATE messages SET handled=1 WHERE id=?").bind(m.id).run();
  flash(c, { sent: "Reply sent.", waiting: "Reply saved in the outbox. It has not been sent.", failed: "Gmail didn't accept the reply. It's in the outbox.", sending: "" }[status], status === "failed");
  return c.redirect(status === "failed" ? "/owner/outbox" : "/owner/inbox", 303);
});

app.get("/owner/outbox", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM outbox ORDER BY id DESC LIMIT 100").all<mail.Outgoing>();
  return html(c, <own.Outbox flash={takeFlash(c)} rows={results} sending={mail.sendingOn(c.env)} />);
});
app.post("/owner/outbox/:id/send", async (c) => {
  if (!mail.sendingOn(c.env)) flash(c, "Sending is turned off.", true);
  else if (await mail.send(c.env, id(c))) flash(c, "Sent.");
  else flash(c, "That message didn't send.", true);
  return c.redirect("/owner/outbox", 303);
});

app.get("/owner/tax", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT substr(departure,1,7) month, COUNT(*) stays, SUM(rent_cents+cleaning_cents) gross FROM bookings WHERE status='confirmed' GROUP BY month ORDER BY month DESC")
    .all<{ month: string; stays: number; gross: number }>();
  return html(c, <own.Tax flash={takeFlash(c)} s={await loadSettings(c.env.DB)} rows={results} />);
});

app.get("/owner/settings", async (c) => html(c, <own.SettingsPage flash={takeFlash(c)} s={await loadSettings(c.env.DB)} />));
app.post("/owner/settings", async (c) => {
  const f = await fields(c);
  try { await saveSettings(c.env.DB, f); } catch (e) {
    if (e instanceof Problem) return html(c, <own.SettingsPage flash={null} error={e.message} s={await loadSettings(c.env.DB)} form={f} />, 400);
    throw e;
  }
  flash(c, "Settings saved.");
  return c.redirect("/owner/settings", 303);
});

// ---------- every 15 minutes ----------

async function scheduled(env: Env) {
  const step = async (name: string, run: () => Promise<unknown>) => { try { await run(); } catch (e) { console.error(`${name} failed`, e); } };
  await step("Calendars", async () => syncAll(env.DB, await loadSettings(env.DB)));
  await step("Holds", () => book.expireHolds(env.DB));
  await step("Attempts", () => env.DB.prepare("DELETE FROM attempts WHERE at < ?").bind(inHours(-24)).run());
  await step("Sign-ups", () => crm.dropOldSignUps(env.DB));
  if (mail.connected(env)) await step("Mail", () => mail.fetchNew(env));
}

export default { fetch: app.fetch, scheduled: (_e, env) => scheduled(env) } satisfies ExportedHandler<Env>;
