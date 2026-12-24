import { subtotal, taxInside, totalDue, type Booking } from "../bookings";
import { LABEL, type Channel } from "../calendar";
import type { Message, Outgoing } from "../mail";
import { CATEGORIES, platformOf } from "../mail/sort";
import { P } from "../property";
import { FIELDS, type Key, type Settings } from "../settings";
import { longDate, money, shortDate, today } from "../util";
import type { Flagged } from "../guests";
import { FlagNote } from "./guests";
import { Act, MonthGrid, Owner, plural, SENT, STATUS, type Flash } from "./layout";
import type { Form, Month } from "./public";

export interface Feed { name: Channel; set: boolean; stale: boolean; last_ok: string | null; error: string | null; link: string }

export const Dashboard = (p: { flash: Flash; missing: string[]; clashes: { who: string; start: string; end: string }[]; feeds: Feed[]; todo: Booking[]; emails: number; waiting: number; captcha: "on" | "testing" | "off";
  stays: { start: string; end: string; kind: string; label: string; link?: string }[] }) => (
  <Owner tab="home" flash={p.flash}><h1>Today</h1>
    {p.clashes.map((c) => <p class="note bad" role="alert"><strong>Double booking:</strong> {c.who} both have {longDate(c.start)} to {longDate(c.end)}. Contact one of the guests now.</p>)}
    {p.missing.length > 0 && <p class="note warn">The public site isn't taking requests yet. Still needed in <a href="/owner/settings">Settings</a>: {p.missing.join(", ")}.</p>}
    {!p.feeds.some((f) => f.set) && <p class="note warn">No outside calendar is connected, so bookings on Airbnb or VRBO can't be seen here. <a href="/owner/calendar">Connect one</a>.</p>}
    {p.captcha !== "on" && <p class="note warn">{p.captcha === "off" ? "Spam protection is off, so bots can send the public forms." : "Spam protection is using test keys, which let everyone through."} Set up Turnstile before you share the site. The README has the steps.</p>}
    {p.feeds.map((f) => f.set && f.stale ? <p class="note bad">{LABEL[f.name]} hasn't refreshed in over two hours{f.error && ` (${f.error})`}. New bookings there may be missing.</p> : null)}
    <div class="two"><div><h2>Needs you</h2>
      {p.todo.length ? <table class="list">{p.todo.map((b) => <tr><td><a href={`/owner/bookings/${b.id}`}>{b.name}</a></td><td>{shortDate(b.arrival)} to {shortDate(b.departure)}</td><td><span class={`tag ${b.status}`}>{STATUS[b.status]}</span></td></tr>)}</table> : <p>No bookings are waiting for you.</p>}
      <p>{p.emails ? <a href="/owner/inbox">{plural(p.emails, "email")} to look at</a> : "No emails need you."}{p.waiting > 0 && <><br /><a href="/owner/outbox">{plural(p.waiting, "message")} not sent yet</a></>}</p></div>
      <div><h2>Coming up</h2>{p.stays.length ? <table class="list">{p.stays.map((x) => <tr><td>{shortDate(x.start)} to {shortDate(x.end)}</td><td>{x.link ? <a href={x.link}>{x.label}</a> : x.label}</td>
        <td><span class={`tag k-${x.kind}`}>{{ airbnb: "Airbnb", vrbo: "VRBO", direct: "Direct", block: "Blocked" }[x.kind]}</span></td></tr>)}</table> : <p>Nothing on the calendar yet.</p>}</div></div>
  </Owner>
);

export const Bookings = (p: { flash: Flash; rows: (Booking & { paid: number })[] }) => (
  <Owner tab="bookings" flash={p.flash}><h1>Direct bookings</h1>
    <div class="acts"><a class="btn" href="/owner/bookings/new">Book a stay and send a contract</a></div>
    {p.rows.length ? <div class="scroll"><table class="list"><tr><th>Guest</th><th>Arrive</th><th>Leave</th><th>Status</th><th class="num">Total</th><th class="num">Received</th></tr>
      {p.rows.map((b) => <tr><td><a href={`/owner/bookings/${b.id}`}>{b.name}</a></td><td>{longDate(b.arrival)}</td><td>{longDate(b.departure)}</td><td><span class={`tag ${b.status}`}>{STATUS[b.status]}</span></td><td class="num">{money(totalDue(b))}</td><td class="num">{money(b.paid)}</td></tr>)}</table></div>
      : <p>Requests from your site appear here. To hold dates without a contract, <a href="/owner/calendar">block them on the calendar</a>.</p>}
  </Owner>
);

export interface BookingData { s: Settings; b: Booking; paid: number; refund: number; free: boolean; flash: Flash; error?: string; askOverride?: boolean; form?: Form; flags: Flagged[]; link: string;
  payments: { cents: number; method: string; reference: string; received_on: string }[]; audit: { at: string; what: string }[]; messages: Message[]; outbox: Outgoing[] }
export const BookingPage = ({ s, b, ...p }: BookingData) => {
  const at = `/owner/bookings/${b.id}`, live = ["approved", "signed", "confirmed"].includes(b.status), left = totalDue(b) - p.paid;
  const amount = (name: string, label: string, c: number) => <label>{label}<input name={name} inputmode="decimal" value={p.form?.[name] ?? (c / 100).toFixed(2)} /></label>;
  return <Owner tab="bookings" flash={p.flash} error={p.error}><h1>{b.name}</h1>
    <p><span class={`tag ${b.status}`}>{STATUS[b.status]}</span> {longDate(b.arrival)} to {longDate(b.departure)}{b.hold_expires && `, held until ${longDate(b.hold_expires)}`}{b.guest_id && <>, <a href={`/owner/guests/${b.guest_id}`}>guest record</a></>}</p>
    <FlagNote flags={p.flags} />
    <div class="two"><div>
      <p>{plural(b.adults, "adult")}{b.children > 0 && `, ${plural(b.children, "child", "children")}`}{b.pets && `. Pets: ${b.pets}`}<br /><a href={`mailto:${b.email}`}>{b.email}</a>{b.phone && `, ${b.phone}`}</p>
      {b.message && <p class="mailbody">{b.message}</p>}
      {["requested", "expired"].includes(b.status) && <><h2>Approve</h2>{!p.free && <p class="note bad">Some of these nights are taken on the calendar.</p>}
        <form method="post" action={`${at}/approve`}><div class="row">{amount("rent", "Rent, tax included", b.rent_cents)}{amount("cleaning", "Cleaning fee", b.cleaning_cents)}{amount("security", "Security deposit", b.security_cents)}{amount("deposit", "Reservation deposit", b.deposit_cents)}</div>
          {p.askOverride && <label class="tick"><input type="checkbox" name="override" value="1" />I checked the calendar on that site myself. These dates are free.</label>}
          {p.flags.length > 0 && <label class="tick"><input type="checkbox" name="allow_guest" value="1" />I've read the do-not-rent warning and want to host this guest anyway.</label>}
          <p>Approving checks your connected calendars, holds the dates for {plural(s.hold_days, "day")} and writes the guest an email with the contract to sign.</p><div class="acts"><button>Approve and hold dates</button></div></form></>}
      {b.status === "requested" && <Act to={`${at}/decline`} cls="danger">Decline</Act>}
      {live && <><h2>Paperwork</h2><p>{b.signed_at ? `Signed by ${b.signed_name} on ${longDate(b.signed_at)}. ` : "Not signed yet. "}<a href={`/stay/${b.token}`}>Open the guest's page and agreement</a></p>
        {b.status === "approved" && <p>To send the contract yourself, copy this private link into your own email:<br /><code>{p.link}</code></p>}
        {b.registered_guests && <p>Staying: {b.registered_guests.split("\n").join(", ")}</p>}
        <div class="acts">{b.status === "signed" && !b.owner_signed_at && <Act to={`${at}/countersign`}>Countersign as {s.owner_name}</Act>}
          {b.id_checked ? <span class="tag confirmed">ID checked</span> : <Act to={`${at}/id-checked`} cls="quiet">I've checked their ID</Act>}</div></>}
      {(live || p.paid > 0) && <><h2>Record money</h2><form method="post" action={`${at}/payment`}><div class="row"><label>Amount<input name="amount" inputmode="decimal" required /></label>
        <label>Method<select name="method">{["Check", "Bank transfer", "Cash", "Other"].map((m) => <option>{m}</option>)}</select></label><label>Check number or note<input name="reference" maxlength={120} /></label><label>Date<input type="date" name="received_on" value={today()} required /></label></div>
        <label class="tick"><input type="checkbox" name="refund" value="1" />This is money I sent back</label><button class="quiet">Record</button></form></>}
      {live && <><h2>Cancel</h2><p>If the guest cancels today, the agreement refunds {money(p.refund)} of the {money(p.paid)} received.</p><Act to={`${at}/cancel`} cls="danger">Cancel booking and release dates</Act></>}
    </div><div>
      <div class="bill"><dl><dt>Rent</dt><dd>{money(b.rent_cents)}</dd><dt>Cleaning</dt><dd>{money(b.cleaning_cents)}</dd><dt>Security deposit</dt><dd>{money(b.security_cents)}</dd><dt class="sum">Total</dt><dd class="sum">{money(totalDue(b))}</dd>
        <dt>Received</dt><dd>{money(p.paid)}</dd><dt>Still owed</dt><dd>{money(left)}</dd>{s.tax_rate_percent > 0 && <><dt>{P.tax_name} inside the total</dt><dd>{money(taxInside(s, subtotal(b)))}</dd></>}</dl></div>
      {p.payments.length > 0 && <><h2>Payments</h2><table class="list">{p.payments.map((x) => <tr><td>{longDate(x.received_on)}</td><td>{x.method} {x.reference}</td><td class="num">{money(x.cents)}</td></tr>)}</table></>}
      {p.outbox.length > 0 && <><h2>Emails to guest</h2><table class="list">{p.outbox.map((o) => <tr><td>{o.subject}</td><td><a class={`tag ${o.status}`} href="/owner/outbox">{SENT[o.status]}</a></td></tr>)}</table></>}
      {p.messages.length > 0 && <><h2>Emails from guest</h2><table class="list">{p.messages.map((m) => <tr><td>{shortDate(m.date)}</td><td><a href={`/owner/inbox/${m.id}`}>{m.subject || "No subject"}</a></td></tr>)}</table></>}
      <h2>History</h2><table class="list">{p.audit.map((a) => <tr><td>{shortDate(a.at)}</td><td>{a.what}</td></tr>)}</table>
    </div></div></Owner>;
};

export const CalendarPage = (p: { flash: Flash; months: Month[]; who: Map<string, string[]>; feeds: Feed[]; blocks: { id: number; start: string; end: string; reason: string }[] }) => (
  <Owner tab="calendar" flash={p.flash}><h1>Calendar</h1>
    <p class="key"><span class="k-direct">Direct</span><span class="k-vrbo">VRBO</span><span class="k-airbnb">Airbnb</span><span class="k-block">Blocked by you</span><span class="k-clash">Double booking</span></p>
    <div class="months">{p.months.map((m) => <MonthGrid {...m} cell={(c) => { const all = p.who.get(c.iso) ?? [], real = all.filter((x) => x !== "block");
      return <span class={"day " + (real.length > 1 ? "k-clash" : all.length ? `k-${real[0] ?? all[0]}` : c.past ? "past" : "")} title={all.join(", ") || undefined}>{c.n}</span>; }} />)}</div>
    <h2>Connections</h2><Act to="/owner/calendar/refresh" cls="quiet">Refresh now</Act>
    {p.feeds.map((f) => <><h3 class="gap">{LABEL[f.name]}</h3><p>{!f.set ? <>Not connected. Paste its calendar link in <a href="/owner/settings">Settings</a>.</> : f.last_ok ? `Last refreshed ${f.last_ok.slice(0, 16).replace("T", " ")} UTC.` : "Not refreshed yet."}{f.error && ` The last try failed: ${f.error}.`}</p>
      <p>Give {LABEL[f.name]} this link to import:<br /><code>{f.link}</code></p></>)}
    <p>Each site gets its own link. Don't swap them. Airbnb says it checks links about every 3 hours, so a stay booked in that gap can still collide.</p>
    <h2>Block dates</h2><form method="post" action="/owner/calendar/block"><div class="row"><label>First night<input type="date" name="start" required /></label><label>Leaves on<input type="date" name="end" required /></label><label>Reason, only you see it<input name="reason" maxlength={120} /></label></div><button>Block</button></form>
    {p.blocks.length > 0 && <table class="list gap">{p.blocks.map((b) => <tr><td>{longDate(b.start)} to {longDate(b.end)}</td><td>{b.reason}</td><td><Act to={`/owner/calendar/unblock/${b.id}`} cls="quiet">Open these dates</Act></td></tr>)}</table>}
  </Owner>
);

export const Inbox = (p: { flash: Flash; all: boolean; ready: boolean; vrbo: boolean; error: string | null; rows: (Message & { advice: string })[] }) => (
  <Owner tab="inbox" flash={p.flash}><h1>Inbox</h1>
    {!p.ready ? <p class="note warn">Gmail isn't connected. Set GMAIL_ADDRESS and the GMAIL_APP_PASSWORD secret, then deploy again.</p> : p.error && <p class="note bad">The last check failed: {p.error}.</p>}
    {p.ready && !p.vrbo && <p class="note">Guest messages from VRBO aren't read here. Answer them on VRBO.</p>}
    <div class="acts"><a class={p.all ? "btn quiet" : "btn"} href="/owner/inbox">Needs you</a><a class={p.all ? "btn" : "btn quiet"} href="/owner/inbox?show=all">Everything</a><Act to="/owner/inbox/refresh" cls="quiet">Check now</Act></div>
    {p.rows.length ? <table class="list">{p.rows.map((m) => <tr><td>{shortDate(m.date)}</td><td><span class={`tag ${m.category}`}>{CATEGORIES[m.category]}</span></td><td><a href={`/owner/inbox/${m.id}`}>{m.subject || "No subject"}</a><br />{m.from_name || m.from_addr}{m.advice && <><br /><strong>{m.advice}</strong></>}</td></tr>)}</table> : <p>Nothing here.</p>}
  </Owner>
);

export const Email = ({ m, ...p }: { flash: Flash; m: Message; advice: string; draft: string; sending: boolean; flags: Flagged[] }) => {
  const ch = platformOf(m.from_addr);
  return <Owner tab="inbox" flash={p.flash}><h1>{m.subject || "No subject"}</h1>
    <p><span class={`tag ${m.category}`}>{CATEGORIES[m.category]}</span> {m.from_name} &lt;{m.from_addr}&gt;, {longDate(m.date)}{m.reservation_id && `, reservation ${m.reservation_id}`}{m.booking_id && <>, <a href={`/owner/bookings/${m.booking_id}`}>open booking</a></>}</p>
    {!m.verified && <p class="note warn">Gmail didn't confirm this sender. Check the address before you act on it.</p>}{p.advice && <p class="note">{p.advice}</p>}<FlagNote flags={p.flags} />
    <div class="mailbody">{m.body}</div>
    {ch ? <p class="gap">Answer this one on {LABEL[ch]}, so the conversation stays with the reservation.</p>
      : <><h2>Reply</h2><form method="post" action={`/owner/inbox/${m.id}/reply`}><label>To {m.from_addr}<textarea name="body" rows={11} maxlength={10000}>{p.draft}</textarea></label><button>{p.sending ? "Send reply" : "Save reply to outbox"}</button></form></>}
    <div class="acts"><Act to={`/owner/inbox/${m.id}/done`} cls="quiet">Mark as done</Act></div></Owner>;
};

export const Outbox = (p: { flash: Flash; rows: Outgoing[]; sending: boolean }) => (
  <Owner tab="outbox" flash={p.flash}><h1>Outbox</h1>{!p.sending && <p class="note warn">Sending is off, so nothing leaves this app. Copy a message by hand, or connect Gmail and set SEND_EMAIL to "true".</p>}
    {p.rows.length ? p.rows.map((o) => <><h3 class="gap">{o.subject}</h3><p><span class={`tag ${o.status}`}>{SENT[o.status]}</span> To {o.to_addr}{o.error && ` (${o.error})`}</p><div class="mailbody">{o.body}</div>
      {p.sending && ["waiting", "failed"].includes(o.status) && <div class="acts"><Act to={`/owner/outbox/${o.id}/send`}>Send</Act></div>}</>) : <p>Nothing here.</p>}
  </Owner>
);

export const Tax = (p: { flash: Flash; s: Settings; rows: { month: string; stays: number; gross: number }[] }) => (
  <Owner tab="tax" flash={p.flash}><h1>{P.tax_name[0]!.toUpperCase() + P.tax_name.slice(1)} on direct stays</h1>
    <p>Confirmed direct bookings by the month the guest leaves, at {p.s.tax_rate_percent}%, with rent and cleaning both treated as taxable. Security deposits and Airbnb or VRBO stays are left out. Check the method with your accountant before filing.</p>
    {p.rows.length ? <table class="list"><tr><th>Month</th><th class="num">Stays</th><th class="num">Booked, tax included</th><th class="num">Before tax</th><th class="num">Tax</th></tr>
      {p.rows.map((r) => { const t = taxInside(p.s, r.gross); return <tr><td>{r.month}</td><td class="num">{r.stays}</td><td class="num">{money(r.gross)}</td><td class="num">{money(r.gross - t)}</td><td class="num">{money(t)}</td></tr>; })}</table> : <p>No confirmed direct stays yet.</p>}
  </Owner>
);

export const SettingsPage = (p: { flash: Flash; error?: string; s: Settings; form?: Form }) => {
  const groups = [...new Set(Object.values(FIELDS).map((f) => f[3]))];
  return <Owner tab="settings" flash={p.flash} error={p.error}><h1>Settings</h1><form method="post">
    {groups.map((g) => <><h2>{g}</h2>{g === "Agreement" && <p>Changes apply to agreements that aren't signed yet.</p>}
      {(Object.keys(FIELDS) as Key[]).filter((k) => FIELDS[k][3] === g).map((k) => { const [label, kind] = FIELDS[k], v = p.form?.[k] ?? String(k === "seasons" ? p.s.seasons_text : p.s[k]);
        return <label>{label}{kind === "area" || kind === "seasons" ? <textarea name={k}>{v}</textarea> : <input name={k} value={v} inputmode={kind === "int" ? "numeric" : kind === "decimal" ? "decimal" : undefined} autocomplete="off" />}</label>; })}</>)}
    <button>Save settings</button></form></Owner>;
};
