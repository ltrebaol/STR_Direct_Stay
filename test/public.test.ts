import { afterEach, beforeEach, expect, test } from "vitest";
import { addDays, today } from "../src/util";
import { SITE, start, type App } from "./server";

let app: App;
beforeEach(async () => { app = await start(); });
afterEach(() => app.stop());

const VERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const A = addDays(today(), 90), B = addDays(A, 4);
const ASK = { name: "Gina Guest", email: "gina@example.com", phone: "1", arrival: A, departure: B, adults: "2", children: "0" };
const JOIN = { name: "Lou List", email: "lou@example.com", agree: "1" };
const all = async <T>(q: string) => (await app.db.prepare(q).all<T>()).results;
const owner = async () => { const o = new app.Browser("198.51.100.9"); await o.login(); return o; };
const lastLink = async () => /\/mail\/\S+/.exec((await all<{ body: string }>("SELECT body FROM outbox ORDER BY id DESC LIMIT 1"))[0]!.body)![0];

test("bots are stopped on both public forms, and a silent check stops everyone", async () => {
  expect((await new app.Browser().go("/")).text).not.toContain("cf-turnstile");
  expect((await (await owner()).go("/owner")).text).toContain("Spam protection is off");
  await app.stop();
  app = await start({ TURNSTILE_SITE_KEY: "site-key", TURNSTILE_SECRET_KEY: "secret-key" });
  const page = await new app.Browser().go("/");
  expect(page.text.match(/data-sitekey="site-key"/g)).toHaveLength(2);
  expect(page.text).not.toContain("secret-key");
  expect(page.headers.get("Content-Security-Policy")).toContain("frame-src https://challenges.cloudflare.com");
  expect((await (await owner()).go("/owner")).text).not.toContain("Spam protection");

  let n = 0;
  const send = async (token?: string) => { // a new address each time, so the rate limit stays out of it
    const g = new app.Browser(`203.0.113.${++n}`), t: Record<string, string> = token ? { "cf-turnstile-response": token } : {};
    return [(await g.go("/request", { ...ASK, ...t })).status, (await g.go("/join", { ...JOIN, ...t })).status];
  };
  app.feeds[VERIFY] = '{"success":true}';
  expect(await send()).toEqual([400, 400]);
  for (const answer of ['{"success":false,"error-codes":["timeout-or-duplicate"]}', '{"success":"yes"}', "oops", 500]) { app.feeds[VERIFY] = answer; expect(await send("t")).toEqual([400, 400]); }
  expect(await all("SELECT id FROM bookings UNION ALL SELECT name FROM signups")).toEqual([]);
  app.feeds[VERIFY] = '{"success":true}';
  expect(await send("t")).toEqual([200, 200]);
});

test("prices are estimates until both sides have signed", async () => {
  const g = new app.Browser(), o = await owner();
  expect((await g.go("/")).text).toContain("This is an estimate, not an offer.");
  const r = await g.go("/request", ASK);
  for (const x of ["Estimated rent", "Estimated total", "not an offer"]) expect(r.text).toContain(x);
  // The owner corrects the price. The agreement carries the corrected one.
  await o.go("/owner/bookings/1/approve", { rent: "2000", cleaning: "150", security: "0", deposit: "1000" });
  const open = (await g.go(r.path)).text;
  expect(open).toContain("$2,150.00");
  expect(open).toContain("final once you and the owner have both signed");
  expect((await all<{ body: string }>("SELECT body FROM outbox"))[0]!.body).toContain("It's final once we've both signed.");
  const sha = /name="sha" value="(\w+)"/.exec(open)![1]!;
  await g.go(r.path + "/sign", { signed_name: "Gina Guest", guests: "Gina", agree: "1", sha });
  expect((await g.go(r.path)).text).toContain("final once you and the owner have both signed");
  await o.go("/owner/bookings/1/countersign", {});
  const done = (await g.go(r.path)).text;
  expect(done).not.toMatch(/estimate|final once/i);
});

test("joining the list takes a yes by email, leaves a record, and can be undone", async () => {
  const g = new app.Browser(), o = await owner();
  for (const x of [{ agree: "" }, { email: "nope" }, { name: "" }, { website: "spam" }]) expect((await g.go("/join", { ...JOIN, ...x })).status).toBe(400);
  expect((await g.go("/join", JOIN)).text).toContain("until you do");
  expect(await all("SELECT id FROM guests")).toEqual([]);
  const link = await lastLink();
  expect((await g.go(link)).text).toContain("Yes, email me"); // opening the link alone changes nothing
  expect(await all("SELECT id FROM guests")).toEqual([]);
  const joined = await g.go(link, { on: "1" });
  expect(joined.text).toContain("on the list");
  expect(await all("SELECT name, email, marketing FROM guests")).toEqual([{ name: "Lou List", email: "lou@example.com", marketing: "yes" }]);
  const [c] = await all<{ how: string; wording: string }>("SELECT how, wording FROM consents");
  expect(c!.how).toMatch(/^Joined on the website on 20.*confirmed by email$/);
  expect(c!.wording).toMatch(/^Yes, email me now and then/);
  expect((await o.go("/owner/guests/1")).text).toContain("They agreed to:");

  const csv = (await o.go("/owner/guests/mailing.csv")).text;
  expect(csv).toContain(`Lou List,lou@example.com,yes,,0,,${SITE}${joined.path}`);
  await o.go("/owner/guests/new", { name: "Lou Two", email: "x@example.com", other_emails: "LOU@example.com" });
  expect((await g.go(joined.path, { on: "0" })).text).toContain("any more offers");
  expect(await all("SELECT marketing FROM guests")).toEqual([{ marketing: "opted_out" }, { marketing: "opted_out" }]);
  expect((await o.go("/owner/guests/mailing.csv")).text).not.toContain("lou");
  expect((await g.go("/mail/" + "x".repeat(32))).status).toBe(404);
  expect((await g.go("/mail/")).status).toBe(404);
});

test("the list form can't be used to flood someone, or to learn who is a guest", async () => {
  await app.db.prepare("INSERT INTO guests(name,email,created_at) VALUES ('Known Guest','lou@example.com','2026-01-01T00:00:00Z')").run();
  const pages = [];
  for (let i = 0; i < 4; i++) pages.push((await new app.Browser(`203.0.113.${i}`).go("/join", JOIN)).text);
  expect(new Set(pages).size).toBe(1);
  expect((await new app.Browser().go("/join", { ...JOIN, email: "new@example.com" })).text).toBe(pages[0]);
  expect(await all("SELECT COUNT(*) n FROM outbox WHERE to_addr='lou@example.com'")).toEqual([{ n: 2 }]);
  await new app.Browser().go(await lastLink(), { on: "1" }); // new@example.com
  const [k] = await all<{ token: string }>("SELECT token FROM signups LIMIT 1");
  await new app.Browser().go(`/mail/${k!.token}`, { on: "1" });
  expect(await all("SELECT name, marketing FROM guests ORDER BY id")).toEqual([{ name: "Known Guest", marketing: "yes" }, { name: "Lou List", marketing: "yes" }]);
});

test("ticking the box on a booking request is recorded once it's approved", async () => {
  const o = await owner();
  await new app.Browser().go("/request", { ...ASK, marketing_ok: "1" });
  expect(await all("SELECT id FROM consents")).toEqual([]);
  await o.go("/owner/bookings/1/approve", { rent: "800", cleaning: "150", security: "0", deposit: "475" });
  expect(await all("SELECT marketing, how FROM consents")).toEqual([{ marketing: "yes", how: "Ticked the box when asking to book" }]);
  await o.go("/owner/guests/1", { name: "Gina Guest", email: "gina@example.com", marketing: "opted_out" });
  expect(await all("SELECT marketing, how FROM consents ORDER BY id DESC LIMIT 1")).toEqual([{ marketing: "opted_out", how: "Set by the owner" }]);
});
