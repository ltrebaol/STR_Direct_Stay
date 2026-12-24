import { raw } from "hono/html";
import { balanceDue, totalDue, type Booking, type Status } from "../bookings";
import { WORDING, type MailPreference } from "../guests";
import { P } from "../property";
import type { Settings } from "../settings";
import { longDate, money } from "../util";
import { MonthGrid, Page, type Cell, type Flash } from "./layout";

export type Form = Record<string, string>;
export interface Month { title: string; weeks: (Cell | null)[][] }

const FINAL = "This is an estimate, not an offer. The final price is the one in the agreement, once you and the owner have both signed it.";
const Captcha = ({ siteKey, action }: { siteKey?: string; action: string }) => siteKey ? <><div class="cf-turnstile check" data-sitekey={siteKey} data-action={action} data-size="flexible"></div>
  <noscript><p class="note warn">Turn on JavaScript to send this form, or email us instead.</p></noscript></> : null;

export const Home = ({ s, months, open, form, error, siteKey, join }: { s: Settings; months: Month[]; open: boolean; form: Form; error?: string; siteKey?: string; join: { form: Form; error?: string } }) => (
  <Page title={`${P.name}, ${P.place}`} description={`${P.headline}. ${P.place}.`} hide={!open} script captcha={Boolean(siteKey)}>
    <header class="wrap top"><strong>{P.name}</strong><a class="btn" href="#dates">See open dates</a></header>
    {P.hero ? <img class="hero" src={`/photos/${P.hero}`} alt={`${P.name}, ${P.place}`} /> : <div class="nohero"></div>}
    <main>
      <div class="wrap lede"><div><h1>{P.headline}</h1><p>{P.intro}</p></div>
        <ul class="facts">{P.facts.map((f) => <li>{f}</li>)}<li>Sleeps {s.max_overnight}</li></ul></div>
      {P.sections.length > 0 && <section><div class="wrap">{P.sections.map((x) => (
        <article class="story">{x.photo && <img src={`/photos/${x.photo}`} alt={x.title} loading="lazy" />}<div><h2>{x.title}</h2><p>{x.text}</p></div></article>))}</div></section>}
      {P.gallery.length > 0 && <div class="wrap gallery">{P.gallery.map((g) => <figure><img src={`/photos/${g.photo}`} alt={g.caption} loading="lazy" /><figcaption>{g.caption}</figcaption></figure>)}</div>}
      <section class="dates" id="dates"><div class="wrap"><h2>Open dates</h2><p>Choose the day you arrive, then the day you leave. Crossed-out nights are taken.</p>
        <div class="months">{months.map((m) => <MonthGrid {...m} cell={(c) => c.past ? <span class="day past">{c.n}</span>
          : <button type="button" class={c.taken ? "day taken" : "day"} data-d={c.iso} aria-label={longDate(c.iso) + (c.taken ? ", night taken" : "")}>{c.n}</button>} />)}</div>
        <button type="button" class="quiet" id="more" hidden>Show more months</button></div></section>
      <section id="book"><div class="wrap"><h2>Request your stay</h2>
        {!open && <p class="note warn">Online requests open soon.{s.contact_email && <> Until then, email <a href={`mailto:${s.contact_email}`}>{s.contact_email}</a>.</>}</p>}
        {error && <p class="note bad" role="alert">{error}</p>}
        <div class="book">
          <form method="post" action="/request#book">
            <div class="row"><label>Arrive<input type="date" id="arrival" name="arrival" value={form.arrival} required /></label><label>Leave<input type="date" id="departure" name="departure" value={form.departure} required /></label></div>
            <label>Full legal name<input name="name" value={form.name} autocomplete="name" maxlength={120} required /></label>
            <div class="row"><label>Email<input type="email" name="email" value={form.email} autocomplete="email" maxlength={200} required /></label><label>Mobile<input type="tel" name="phone" value={form.phone} autocomplete="tel" maxlength={40} required /></label></div>
            <div class="row"><label>Adults<input type="number" name="adults" min="1" max={s.max_overnight} value={form.adults ?? "2"} required /></label><label>Children<input type="number" name="children" min="0" max={s.max_overnight} value={form.children ?? "0"} required /></label></div>
            <label>Pets, if any<input name="pets" value={form.pets} maxlength={200} /></label>
            <label>Anything we should know<textarea name="message" maxlength={3000}>{form.message}</textarea></label>
            <label class="tick"><input type="checkbox" name="marketing_ok" value="1" checked={form.marketing_ok === "1"} />{WORDING.booking}</label>
            <div class="trap" aria-hidden="true"><label>Website<input name="website" tabindex={-1} autocomplete="off" /></label></div>
            {open && <Captcha siteKey={siteKey} action="request" />}<button disabled={!open}>Send request</button>
          </form>
          <aside><h3>Price estimate</h3><div class="bill" id="bill" aria-live="polite">Pick your dates to see an estimate.</div>
            <p class="after">{FINAL}</p>
            <p>Sending a request costs nothing. We reply with an agreement to sign, and a {s.deposit_percent}% deposit confirms the dates.</p>
            <ul>{P.rules.map((r) => <li>{r}</li>)}</ul></aside>
        </div></div></section>
      <section class="dates" id="join"><div class="wrap"><h2>Join our mailing list</h2><p>Hear about open dates and offers now and then. We'll email you a link to confirm.</p>
        {join.error && <p class="note bad" role="alert">{join.error}</p>}
        <form class="narrow" method="post" action="/join#join">
          <label>Name<input name="name" value={join.form.name} autocomplete="name" maxlength={120} required /></label><label>Email<input type="email" name="email" value={join.form.email} autocomplete="email" maxlength={200} required /></label>
          <label class="tick"><input type="checkbox" name="agree" value="1" required />{WORDING.list}</label>
          <div class="trap" aria-hidden="true"><label>Website<input name="website" tabindex={-1} autocomplete="off" /></label></div>
          <Captcha siteKey={siteKey} action="join" /><button>Join the list</button></form></div></section>
    </main>
    <Foot s={s} />
  </Page>
);

const Foot = ({ s }: { s: Settings }) => (
  <footer><div class="wrap">{P.name}, {P.place}
    {s.contact_email && <><br /><a href={`mailto:${s.contact_email}`}>{s.contact_email}</a></>}
    {s.license_number && <><br />{P.license_label}: {s.license_number}</>}</div></footer>
);

export const MailPage = ({ s, m, flash }: { s: Settings; m: MailPreference; flash: Flash }) => (
  <Page hide title={`Emails from ${P.name}`}><header class="wrap top"><strong>{P.name}</strong></header>
    <main class="wrap"><section><h1>{m.on ? "Emails about open dates" : "Join our mailing list"}</h1>{flash && <p class="note" role="status">{flash.text}</p>}
      <form method="post"><p>{m.on ? <>We may email {m.email} about open dates and offers. You can stop here. We'll still write to you about a stay you've booked.</> : <>{m.email} isn't on our mailing list. {WORDING.list}</>}</p>
        <button name="on" value={m.on ? "0" : "1"}>{m.on ? "Stop these emails" : "Yes, email me"}</button></form></section></main><Foot s={s} /></Page>
);

const HEAD: Record<Status, string> = { requested: "We have your request", approved: "Your dates are held", signed: "Thank you for signing", confirmed: "Your stay is confirmed", declined: "We can't host these dates", cancelled: "This booking is cancelled", expired: "The hold on these dates ended" };

function next(s: Settings, b: Booking, paid: number): string {
  const left = totalDue(b) - paid;
  if (b.status === "requested") return "Keep this page's link. We'll answer soon, and nothing is owed yet. The price below is an estimate. Your dates aren't held until we reply.";
  if (b.status === "approved") return `Held until ${longDate(b.hold_expires!)}. Read the agreement, sign at the bottom, then send the ${money(b.deposit_cents)} deposit.`;
  if (b.status === "signed") return paid < b.deposit_cents ? `Next, please send the ${money(b.deposit_cents)} deposit. ${s.payment_instructions}` : "We have your deposit and will confirm once we've countersigned.";
  if (b.status === "confirmed") return left > 0 ? `The remaining ${money(left)} is due by ${longDate(balanceDue(s, b))}. ${s.payment_instructions}` : "You're paid in full.";
  return `Questions? Email ${s.contact_email}.`;
}

export const Stay = ({ s, b, paid, agreement, sha, flash, error, form }: { s: Settings; b: Booking; paid: number; agreement: string | null; sha: string | null; flash: Flash; error?: string; form: Form }) => (
  <Page hide title={`Your stay at ${P.name}`}>
    <header class="wrap top"><strong>{P.name}</strong></header>
    <main class="wrap"><h1>{HEAD[b.status]}</h1>
      {flash && <p class="note" role="status">{flash.text}</p>}{error && <p class="note bad" role="alert">{error}</p>}
      <p>{next(s, b, paid)}</p>
      <div class="bill narrow"><dl><dt>Arrive</dt><dd>{longDate(b.arrival)}, {P.checkin}</dd><dt>Leave</dt><dd>{longDate(b.departure)}, {P.checkout}</dd><dt>Guests</dt><dd>{b.adults + b.children}</dd>
        <dt>{b.owner_signed_at ? "Rent" : b.agreement_html || b.status === "approved" ? "Rent in the agreement" : "Estimated rent"}, tax included</dt><dd>{money(b.rent_cents)}</dd><dt>Cleaning</dt><dd>{money(b.cleaning_cents)}</dd>
        {b.security_cents > 0 && <><dt>Refundable security deposit</dt><dd>{money(b.security_cents)}</dd></>}
        <dt class="sum">{b.owner_signed_at || agreement ? "Total" : "Estimated total"}</dt><dd class="sum">{money(totalDue(b))}</dd>{paid > 0 && <><dt>Received</dt><dd>{money(paid)}</dd></>}</dl></div>
      {!b.owner_signed_at && <p class="after">{agreement ? "The price is final once you and the owner have both signed the agreement." : FINAL}</p>}
      {agreement && <section><h2>Rental agreement</h2><div class="agreement scroll">{raw(agreement)}
        {b.signed_at && <><h2>Registered overnight guests</h2><p>{b.registered_guests.split("\n").map((g) => <>{g}<br /></>)}</p>
          <h2>Signatures</h2><p>Guest: {b.signed_name}, signed electronically {longDate(b.signed_at)}<br />
            Owner: {b.owner_signed_at ? `${b.owner_signed_name}, signed electronically ${longDate(b.owner_signed_at)}` : "not yet signed"}<br /><small>Document fingerprint: <code>{sha}</code></small></p></>}</div>
        {b.status === "approved" && <form class="sign" method="post" action={`/stay/${b.token}/sign`}><input type="hidden" name="sha" value={sha!} /><h2>Sign</h2>
          <label>Everyone staying overnight, one full name per line. Add "minor" after anyone under 18.<textarea name="guests" maxlength={3000} required>{form.guests ?? b.name}</textarea></label>
          <label>Type your full legal name<input name="signed_name" value={form.signed_name} autocomplete="name" maxlength={120} required /></label>
          <label class="tick"><input type="checkbox" name="agree" value="1" required />I have read this agreement and its rules, I agree to them, and I agree that typing my name is my signature.</label>
          <button>Sign agreement</button></form>}</section>}
    </main><Foot s={s} />
  </Page>
);
