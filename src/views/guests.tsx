import type { Consent, Flagged, Guest, GuestRow, Imported, PastStay, Show } from "../guests";
import { COLUMNS, MARKETING, SHOW } from "../guests";
import type { Booking } from "../bookings";
import { longDate, money } from "../util";
import { Act, Owner, plural, STATUS, type Flash } from "./layout";
import type { Form } from "./public";

const SOURCE: Record<string, string> = { vrbo: "VRBO", airbnb: "Airbnb", direct: "Direct", other: "Other" };

export const FlagNote = ({ flags }: { flags: Flagged[] }) => <>{flags.map((f) => (
  <p class="note bad" role="alert"><strong>Do not rent:</strong> same {f.by} as <a href={`/owner/guests/${f.id}`}>{f.name}</a>. Your reason: {f.reason}</p>))}</>;

export const Guests = (p: { flash: Flash; show: Show; q: string; rows: GuestRow[] }) => (
  <Owner tab="guests" flash={p.flash}><h1>Guests</h1>
    <div class="acts"><a class="btn" href="/owner/guests/new">Add a guest</a><a class="btn quiet" href="/owner/guests/import">Import</a><a class="btn quiet" href="/owner/guests/export.csv">Download list</a><a class="btn quiet" href="/owner/guests/mailing.csv">Download mailing list</a></div>
    <form method="get" class="row"><label>Name, email, phone or note<input type="search" name="q" value={p.q} /></label>
      <label>Show<select name="show">{(Object.keys(SHOW) as Show[]).map((k) => <option value={k} selected={k === p.show}>{SHOW[k]}</option>)}</select></label><div class="line-up"><button class="quiet">Search</button></div></form>
    {p.rows.length ? <><div class="scroll"><table class="list"><tr><th>Guest</th><th>Email</th><th>Phone</th><th class="num">Stays</th><th>Last left</th><th></th></tr>
      {p.rows.map((g) => <tr><td><a href={`/owner/guests/${g.id}`}>{g.name}</a></td><td>{g.email}</td><td>{g.phone}</td><td class="num">{g.stays}</td><td>{g.last ? longDate(g.last) : ""}</td>
        <td>{g.do_not_rent ? <span class="tag failed">Do not rent</span> : g.marketing === "opted_out" && <span class="tag">No marketing</span>}</td></tr>)}</table></div>
      {p.rows.length === 500 && <p>Showing the first 500. Search to narrow the list.</p>}</> : <p>{p.q || p.show !== "all" ? "Nobody matches." : "Your list is empty. Import past guests, or approve a booking and the guest is added."}</p>}
  </Owner>
);

export const GuestPage = (p: { flash: Flash; error?: string; g: Guest | null; form?: Form; stays: PastStay[]; bookings: Booking[]; consents: Consent[] }) => {
  const g = p.g, at = `/owner/guests/${g?.id ?? "new"}`, v = (k: "name" | "email" | "phone" | "other_emails" | "notes") => p.form?.[k] ?? g?.[k] ?? "";
  return <Owner tab="guests" flash={p.flash} error={p.error}><h1>{g?.name ?? "Add a guest"}</h1>
    {g?.do_not_rent === 1 && <p class="note bad"><strong>Do not rent</strong> since {longDate(g.do_not_rent_at!)}: {g.do_not_rent_reason}</p>}
    <div class="two"><div>
      {g && <a class={g.do_not_rent ? "btn quiet" : "btn"} href={`/owner/bookings/new?guest=${g.id}`}>Book a stay and send a contract</a>}
      <form method="post" action={at} class="after"><label>Name<input name="name" value={v("name")} maxlength={120} required /></label>
        <div class="row"><label>Email<input type="email" name="email" value={v("email")} maxlength={200} /></label><label>Phone<input name="phone" value={v("phone")} maxlength={40} /></label></div>
        <label>Other emails, separated by semicolons<input name="other_emails" value={v("other_emails")} /></label>
        <label>Marketing emails<select name="marketing">{Object.entries(MARKETING).map(([k, text]) => <option value={k} selected={k === (p.form?.marketing ?? g?.marketing)}>{text}</option>)}</select></label>
        <label>Notes, only you see them<textarea name="notes" maxlength={5000}>{v("notes")}</textarea></label><button>Save</button></form>
    </div>{g && <div>
      <h2>Stays</h2>{p.stays.length + p.bookings.length ? <table class="list">
        {p.bookings.map((b) => <tr><td><a href={`/owner/bookings/${b.id}`}>{longDate(b.arrival)} to {longDate(b.departure)}</a></td><td><span class={`tag ${b.status}`}>{STATUS[b.status]}</span></td></tr>)}
        {p.stays.map((s) => <tr><td>{longDate(s.arrival)} to {longDate(s.departure)}{s.notes && <><br />{s.notes}</>}</td><td>{SOURCE[s.source] ?? s.source} {s.reservation_id}{s.cents !== null && <><br />{money(s.cents)}</>}</td></tr>)}</table> : <p>None recorded.</p>}
      {p.consents.length > 0 && <><h2>Marketing emails</h2><table class="list">{p.consents.map((c) => <tr><td>{longDate(c.at)}</td><td><strong>{MARKETING[c.marketing]}.</strong> {c.how}.{c.wording && <><br />They agreed to: "{c.wording}"</>}</td></tr>)}</table></>}
      <h2>Do not rent</h2>{g.do_not_rent ? <Act to={`${at}/allow`} cls="quiet">Allow this guest again</Act>
        : <form method="post" action={`${at}/do-not-rent`}><p>You'll get a warning if they ask to book, and they're left out of the mailing list. The guest isn't told.</p>
          <label>Reason. Keep to facts, such as damage or money owed.<input name="reason" maxlength={500} required /></label><button class="danger">Mark as do not rent</button></form>}
      <h2>Remove</h2><form method="post" action={`${at}/remove`}><label class="tick"><input type="checkbox" name="sure" value="1" required />Delete this guest and their past stays. This can't be undone.</label><button class="danger">Delete</button></form>
    </div>}</div></Owner>;
};

export const ImportPage = (p: { error?: string; done?: Imported }) => (
  <Owner tab="guests" error={p.error}><h1>Import guests</h1>
    {p.done && <><p class="note">Added {plural(p.done.guests, "guest")} and {plural(p.done.stays, "stay")}.{p.done.known > 0 && ` Already here: ${plural(p.done.known, "stay")}.`}</p>
      {p.done.problems.length > 0 && <><p class="note warn">Skipped {plural(p.done.problems.length, "row")}. Fix them and import the file again; nothing is added twice.</p><ul>{p.done.problems.slice(0, 50).map((x) => <li>{x}</li>)}</ul></>}</>}
    <p>Choose a CSV file with one row per stay. Only the name is required. The first line names the columns:</p><p><code>{COLUMNS.join(",")}</code></p>
    <p>Dates look like 2026-08-27. Source is vrbo, airbnb, direct or other. Rows with the same email, or the same phone and last name, become one guest. Importing again never overwrites your edits.</p>
    <form method="post" enctype="multipart/form-data"><label>CSV file<input type="file" name="file" accept=".csv,text/csv" required /></label><button>Import</button></form>
  </Owner>
);

export const NewBooking = (p: { error?: string; form: Form; flags: Flagged[]; most: number }) => {
  const f = p.form;
  return <Owner tab="bookings" error={p.error}><h1>Book a stay</h1><FlagNote flags={p.flags} />
    <p>Fill this in for a guest you've already talked to. Next you check the price. Then the dates are held and the contract is ready to sign.</p>
    <form method="post"><input type="hidden" name="guest" value={f.guest} />
      <div class="row"><label>Arrive<input type="date" name="arrival" value={f.arrival} required /></label><label>Leave<input type="date" name="departure" value={f.departure} required /></label></div>
      <label>Full legal name, as it goes in the contract<input name="name" value={f.name} maxlength={120} required /></label>
      <div class="row"><label>Email<input type="email" name="email" value={f.email} maxlength={200} required /></label><label>Mobile<input name="phone" value={f.phone} maxlength={40} /></label></div>
      <div class="row"><label>Adults<input type="number" name="adults" min="1" max={p.most} value={f.adults ?? "2"} required /></label><label>Children<input type="number" name="children" min="0" max={p.most} value={f.children ?? "0"} required /></label></div>
      <label>Pets, if any<input name="pets" value={f.pets} maxlength={200} /></label><button>Next: check the price</button></form></Owner>;
};
