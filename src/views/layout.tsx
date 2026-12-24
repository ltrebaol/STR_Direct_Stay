import type { Child } from "hono/jsx";
import { P } from "../property";
import type { Status } from "../bookings";
import type { Outgoing } from "../mail";

/** The one credit to the makers. Remove it here if you like. */
const CREDIT = { text: "A free tool from Loomforth", url: "https://loomforth.ai" };

export type Flash = { text: string; bad?: boolean } | null;
export const STATUS: Record<Status, string> = { requested: "Needs your answer", approved: "Waiting for signature", signed: "Signed", confirmed: "Confirmed", declined: "Declined", cancelled: "Cancelled", expired: "Hold ended" };
export const SENT: Record<Outgoing["status"], string> = { waiting: "Not sent", sending: "Unclear, check Gmail's Sent folder", sent: "Sent", failed: "Failed" };
const TABS = [["home", "Today", ""], ["bookings", "Bookings", "/bookings"], ["guests", "Guests", "/guests"], ["calendar", "Calendar", "/calendar"], ["inbox", "Inbox", "/inbox"], ["outbox", "Outbox", "/outbox"], ["tax", "Tax", "/tax"], ["settings", "Settings", "/settings"]] as const;
export type Tab = (typeof TABS)[number][0];

export const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
export const Act = (p: { to: string; cls?: string; children?: Child }) => <form method="post" action={p.to}><button class={p.cls}>{p.children}</button></form>;

export const Page = (p: { title?: string; hide?: boolean; description?: string; script?: boolean; captcha?: boolean; cls?: string; children?: Child }) => (
  <html lang="en">
    <head>
      <meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />
      <title>{p.title ?? P.name}</title>
      {p.description && <meta name="description" content={p.description} />}
      {p.hide && <meta name="robots" content="noindex" />}
      <link rel="stylesheet" href="/site.css" /><link rel="stylesheet" href="/theme.css" />
      {p.script && <script src="/site.js" defer></script>}
      {p.captcha && <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>}
    </head>
    <body class={p.cls}>{p.children}</body>
  </html>
);

export const Owner = (p: { tab: Tab; flash?: Flash; error?: string; children?: Child }) => (
  <Page hide cls="owner" title={`${TABS.find((t) => t[0] === p.tab)![1]}, ${P.name}`}>
    <nav aria-label="Owner"><div class="wrap">
      {TABS.map(([k, label, path]) => <a href={`/owner${path}`} class={p.tab === k ? "on" : undefined} aria-current={p.tab === k ? "page" : undefined}>{label}</a>)}
      <form method="post" action="/owner/logout"><button>Sign out</button></form>
    </div></nav>
    <main><div class="wrap">
      {p.flash && <p class={p.flash.bad ? "note bad" : "note"} role="status">{p.flash.text}</p>}
      {p.error && <p class="note bad" role="alert">{p.error}</p>}
      {p.children}
    </div></main>
    <footer><div class="wrap"><a href={CREDIT.url}>{CREDIT.text}</a></div></footer>
  </Page>
);

export const Notice = (p: { title: string; text: string }) => (
  <Page hide title={p.title}><div class="wrap"><section><h1>{p.title}</h1><p>{p.text}</p><p><a href="/">Back to {P.name}</a></p></section></div></Page>
);
export const Login = (p: { flash: Flash }) => (
  <Page hide title="Owner sign in"><div class="wrap"><section><h1>Owner sign in</h1>
    {p.flash && <p class="note bad" role="alert">{p.flash.text}</p>}
    <form method="post" action="/owner/login"><label>Password<input type="password" name="password" autocomplete="current-password" required autofocus /></label><button>Sign in</button></form>
  </section></div></Page>
);

export interface Cell { n: number; iso: string; taken: boolean; past: boolean }
export const MonthGrid = (p: { title: string; weeks: (Cell | null)[][]; cell: (c: Cell) => Child }) => (
  <div class="month"><h3>{p.title}</h3><table>
    <tr>{["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((d) => <th>{d}</th>)}</tr>
    {p.weeks.map((w) => <tr>{w.map((c) => <td>{c && p.cell(c)}</td>)}</tr>)}
  </table></div>
);
