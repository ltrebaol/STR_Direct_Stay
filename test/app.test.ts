import { afterEach, beforeEach, expect, test } from "vitest";
import { addDays, today } from "../src/util";
import { FEEDS, fakeGmail, ics, PASSWORD, SITE, start, type App } from "./server";

let app: App;
beforeEach(async () => { app = await start(); });
afterEach(() => app.stop());

const A = addDays(today(), 90), B = addDays(A, 4), d = (n: number) => addDays(A, n);
const ASK = { name: "Gina <b>Guest", email: "gina@example.com", phone: "1", arrival: A, departure: B, adults: "2", children: "0", message: "<script>x</script>" };
const AMOUNTS = { rent: "800", cleaning: "150", security: "0", deposit: "475" };
const row = <T>(q: string) => app.db.prepare(q).first<T>();
const free = async (a = A, b = B) => !(await new app.Browser().go(`/quote?arrival=${a}&departure=${b}`)).text.includes("error");
const owner = async () => { const o = new app.Browser("198.51.100.9"); expect((await o.login()).path).toBe("/owner"); return o; };

test("a whole booking, from request to cancellation", async () => {
  const guest = new app.Browser(), o = await owner();
  const r = await guest.go("/request", ASK);
  expect(r.path).toMatch(/^\/stay\//);
  expect(await free()).toBe(true); // a request alone must not block dates

  expect((await o.go("/owner/bookings/1/approve", AMOUNTS)).status).toBe(200);
  expect(await free()).toBe(false);
  expect((await row<{ body: string }>("SELECT body FROM outbox"))!.body).toContain(SITE + r.path);

  const page = (await guest.go(r.path)).text;
  expect(page).toContain("Gina &#60;b&#62;Guest");
  expect(page).not.toContain("Gina <b>Guest");
  expect(page).toContain("$475.00");
  const sha = /name="sha" value="(\w+)"/.exec(page)![1]!, sig = { signed_name: "gina <b>guest", guests: "Gina\nTom", agree: "1", sha };
  expect((await guest.go(r.path + "/sign", { ...sig, signed_name: "Someone Else" })).status).toBe(400);
  expect((await guest.go(r.path + "/sign", { ...sig, sha: "0".repeat(64) })).text).toContain("changed");
  expect((await guest.go(r.path + "/sign", sig)).text).toContain("Your agreement is signed");
  await app.set({ owner_name: "New Owner" }); // later edits must not alter what was signed
  expect((await guest.go(r.path)).text).toContain("Olive Owner");

  const pay = (amount: string) => o.go("/owner/bookings/1/payment", { amount, method: "Check", received_on: today() });
  const status = async () => (await row<{ status: string }>("SELECT status FROM bookings"))!.status;
  await pay("474.99");
  await o.go("/owner/bookings/1/countersign", {});
  expect(await status()).toBe("signed");
  await pay("0.01");
  expect(await status()).toBe("confirmed");
  expect((await o.go("/owner/tax")).text).toContain("$74.42");
  await o.go("/owner/bookings/1/cancel", {});
  expect(await free()).toBe(true);
});

test("two approvals for the same nights: one wins, even at the same moment", async () => {
  const g = new app.Browser(), o = await owner();
  await g.go("/request", ASK); await g.go("/request", { ...ASK, arrival: d(3), departure: d(7) });
  const got = await Promise.all([1, 2].map((n) => o.go(`/owner/bookings/${n}/approve`, AMOUNTS)));
  expect(got.map((r) => r.status).sort()).toEqual([200, 400]);
});

test("approval looks at Airbnb and VRBO first, and stops if it can't", async () => {
  await new app.Browser().go("/request", ASK);
  const o = await owner();
  app.feeds[FEEDS.vrbo] = 500;
  const r = await o.go("/owner/bookings/1/approve", AMOUNTS);
  expect([r.status, r.text.includes("Couldn&#39;t refresh VRBO")]).toEqual([400, true]);
  app.feeds[FEEDS.vrbo] = ics([d(1), d(2), "Reserved - Jane"]);
  expect((await o.go("/owner/bookings/1/approve", { ...AMOUNTS, override: "1" })).text).toContain("now taken on another calendar");
  app.feeds[FEEDS.vrbo] = 500;
  await app.db.prepare("UPDATE channels SET events='[]'").run();
  expect((await o.go("/owner/bookings/1/approve", { ...AMOUNTS, override: "1" })).status).toBe(200);
});

test("a stay on one channel reaches the other, without the guest's name", async () => {
  app.feeds[FEEDS.vrbo] = ics([A, B, "Reserved - Jane Doe"]);
  await app.tick();
  const air = await app.nightsFor("airbnb");
  expect(air.spans).toEqual([[A, B]]);
  expect(air.text).not.toContain("Jane");
  expect((await app.nightsFor("vrbo")).spans).toEqual([]);
  expect([await free(), await free(B, d(8))]).toEqual([false, true]); // departure day is open
});

test("a cancelled stay isn't kept alive by the other site's echo", async () => {
  app.feeds[FEEDS.vrbo] = ics([A, B, "Reserved"]);
  await app.tick(); await app.nightsFor("airbnb"); // Airbnb polls us, then republishes it with a real block next to it
  app.feeds[FEEDS.airbnb] = ics([A, d(6), "Airbnb (Not available)"]);
  await app.tick();
  expect((await app.nightsFor("vrbo")).spans).toEqual([[B, d(6)]]);
  app.feeds[FEEDS.vrbo] = ics();
  await app.tick();
  expect(await free()).toBe(true);
});

test("a real double booking is reported", async () => {
  app.feeds[FEEDS.vrbo] = ics([A, B, "Reserved"]);
  await app.tick(); await app.nightsFor("airbnb");
  app.feeds[FEEDS.airbnb] = ics([d(3), d(6), "Reserved"]);
  await app.tick();
  expect((await (await owner()).go("/owner")).text).toMatch(/Double booking:<\/strong> Airbnb and VRBO/);
});

test("a broken calendar link keeps the last good copy", async () => {
  app.feeds[FEEDS.vrbo] = ics([A, B, "Reserved"]);
  await app.tick();
  for (const bad of [500, "<html>sign in</html>"]) {
    app.feeds[FEEDS.vrbo] = bad;
    await app.tick();
    expect(await free()).toBe(false);
  }
  expect((await row<{ error: string }>("SELECT error FROM channels WHERE name='vrbo'"))!.error).toBe("not a complete calendar file");
});

test("unpaid holds end; paid ones stay", async () => {
  const g = new app.Browser(), o = await owner();
  await g.go("/request", ASK); await g.go("/request", { ...ASK, arrival: B, departure: d(8) });
  for (const n of [1, 2]) await o.go(`/owner/bookings/${n}/approve`, AMOUNTS);
  await o.go("/owner/bookings/2/payment", { amount: "100", received_on: today() });
  await app.db.prepare("UPDATE bookings SET hold_expires='2020-01-01T00:00:00Z'").run();
  await app.tick();
  expect((await app.db.prepare("SELECT status FROM bookings ORDER BY id").all()).results).toEqual([{ status: "expired" }, { status: "approved" }]);
});

test.each([[30, "$950.00"], [29, "$475.00"], [7, "$475.00"], [6, "$150.00"]])("cancelling %i days ahead refunds %s", async (days, want) => {
  const o = await owner(), a = addDays(today(), days);
  await new app.Browser().go("/request", { ...ASK, arrival: a, departure: addDays(a, 4) });
  await o.go("/owner/bookings/1/approve", AMOUNTS);
  expect((await o.go("/owner/bookings/1/payment", { amount: "950", received_on: today() })).text).toContain(`the agreement refunds ${want} of the $950.00`);
});

test("bad requests are turned away", async () => {
  const g = new app.Browser();
  for (const x of [{ email: "nope" }, { adults: "40" }, { adults: "1.5" }, { children: "-1" }, { departure: A }, { arrival: "x" }, { website: "spam" }, { arrival: "2020-01-01", departure: "2020-01-05" }])
    expect((await g.go("/request", { ...ASK, ...x } as Record<string, string>)).status, JSON.stringify(x)).toBe(400);
  expect((await g.go("/request", ASK, { Origin: "https://evil.example" })).status).toBe(403);
  expect((await row<{ n: number }>("SELECT COUNT(*) n FROM bookings"))!.n).toBe(0);
  const codes = []; for (let i = 0; i < 6; i++) codes.push((await new app.Browser("203.0.113.77").go("/request", ASK)).status);
  expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
});

test("owner pages need the password", async () => {
  const paths = ["", "/bookings", "/bookings/1", "/bookings/new", "/guests", "/guests/new", "/guests/import", "/guests/export.csv", "/guests/mailing.csv", "/calendar", "/inbox", "/outbox", "/tax", "/settings"], x = new app.Browser();
  for (const p of paths) expect((await x.go("/owner" + p)).path).toBe("/owner/login");
  expect((await x.go("/owner/settings", { owner_name: "Eve" })).path).toBe("/owner/login");
  x.jar.set("owner", `${Date.now() + 1e9}.${btoa("x".repeat(32))}`);
  expect((await x.go("/owner")).path).toBe("/owner/login");
  await new app.Browser().go("/request", ASK);
  const o = await owner();
  for (const p of paths) expect((await o.go("/owner" + p)).status, p).toBe(200);
  expect((await o.go("/owner/bookings/99")).status).toBe(404);
  const codes = []; for (let i = 0; i < 9; i++) codes.push((await x.go("/owner/login", { password: "no" })).status);
  expect(codes.at(-1)).toBe(429);
});

test("the site stays closed until setup is done", async () => {
  await app.set({ owner_name: "" });
  const g = new app.Browser();
  expect((await g.go("/")).text).toContain("noindex");
  expect((await g.go("/request", ASK)).status).toBe(400);
  expect((await g.go("/calendar/airbnb/guess.ics")).status).toBe(404);
});

test("reads Gmail without changing it, and sends only when told to", async () => {
  const gmail = await fakeGmail();
  await app.stop();
  app = await start({ GMAIL_ADDRESS: "house@example.com", GMAIL_APP_PASSWORD: 'app"pass', SEND_EMAIL: "true", TEST_MAIL_SERVER: gmail.address });
  try {
    const mail = (from: string, subject: string, body: string, n: number, extra = "") => `${extra}From: ${from}\r\nSubject: ${subject}\r\nMessage-ID: <${n}@x>\r\nDate: Thu, 24 Dec 2026 10:00:00 -0500\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`;
    gmail.inbox.push(
      mail("Vrbo <x@vrbo.com>", "Instant Booking from Pat", `HA-ABC123 ${A} to ${B}`, 1, "Authentication-Results: mx.google.com; dmarc=pass\r\n"),
      mail("Vrbo <x@vrbo.com>", "Reservation confirmed", "é", 2, "Authentication-Results: mx.google.com; dmarc=fail\r\nAuthentication-Results: mx.google.com; dmarc=pass\r\n"),
      mail("Robin <robin@example.com>", "Lake house", `Is ${d(10)} to ${d(14)} available?`, 3));
    await app.tick(); await app.tick();
    const { results } = await app.db.prepare("SELECT category, verified, reservation_id, arrival, body FROM messages ORDER BY id").all();
    expect(results).toMatchObject([{ category: "booking", verified: 1, reservation_id: "HA-ABC123", arrival: A }, { verified: 0, body: "é" }, { category: "inquiry", arrival: d(10) }]);
    expect(gmail.commands.filter((x) => x.startsWith("UID FETCH") && x.includes("BODY.PEEK[]")).length).toBe(3); // second run fetched nothing again
    expect(gmail.commands.filter((x) => /SELECT|STORE|EXPUNGE|COPY|MOVE|DELETE|APPEND/.test(x) || (/FETCH/.test(x) && !/BODY\.PEEK/.test(x)))).toEqual([]);

    const o = await owner(), page = (await o.go("/owner/inbox/3")).text;
    expect(page).toContain("is open. My price estimate for 4 nights is");
    expect(page).toContain(`${SITE}/?arrival=${d(10)}`);
    expect((await o.go("/owner/inbox/3/reply", { body: "Hi Robin,\nyes." })).text).toContain("Reply sent.");
    expect(gmail.sent).toHaveLength(1);
    expect(gmail.sent[0]).toContain("To: robin@example.com\r\n");
    expect(gmail.sent[0]).toContain("In-Reply-To: <3@x>");
    expect(Buffer.from(gmail.sent[0]!.split("\r\n\r\n")[1]!, "base64").toString()).toBe("Hi Robin,\r\nyes.");
  } finally { gmail.close(); }
});

test("VRBO emails: dates and numbers carry over, and copies stay quiet", async () => {
  const gmail = await fakeGmail();
  await app.stop();
  app = await start({ GMAIL_ADDRESS: "house@example.com", GMAIL_APP_PASSWORD: 'app"pass', READ_VRBO_MESSAGES: "true", TEST_MAIL_SERVER: gmail.address });
  try {
    const mail = (from: string, subject: string, text: string, n: number, html = text) => `Authentication-Results: mx.google.com; dmarc=pass\r\nFrom: Vrbo <${from}>\r\nSubject: ${subject}\r\nMessage-ID: <v${n}@x>\r\nDate: Thu, 24 Dec 2026 10:0${n}:00 -0500\r\nMIME-Version: 1.0\r\nContent-Type: multipart/alternative; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\n${text}\r\n--b\r\nContent-Type: text/html\r\n\r\n<p>${html}</p>\r\n--b--\r\n`;
    const guest = "sender@messages.homeaway.com", hidden = '<a href="https://example.com/HA-ABC123">Reply</a>';
    gmail.inbox.push(
      mail(guest, "Instant Booking from Pat: Aug 27 - Aug 30, 2027 - Vrbo #1234567", "Reservation ID: HA-ABC123\r\nDates: Aug 27 - Aug 30, 2027", 1),
      mail(guest, "Reservation from Pat: Aug 28 - Aug 31, 2027 - Vrbo #1234567", "Can we bring a dog?", 2, hidden),
      mail(guest, "Reservation from Pat: Aug 28 - Aug 31, 2027 - Vrbo #1234567", "Can we bring a dog?", 3, hidden),
      mail("vrbo@partners.expediagroup.com", "Your reservation HA-ABC123 was canceled at Property 1234567", "Sorry", 4),
      mail("noreply@payment.homeaway.com", "Vrbo Online Payments - Deposit statement for Vrbo", "HA-ABC123 $10.00 HA-DEF456 -$5.00", 5));
    await app.tick();
    const { results } = await app.db.prepare("SELECT category, reservation_id rid, arrival, handled FROM messages ORDER BY id").all();
    expect(results).toEqual([
      { category: "booking", rid: "HA-ABC123", arrival: "2027-08-27", handled: 0 },
      { category: "guest", rid: "HA-ABC123", arrival: "2027-08-28", handled: 0 },
      { category: "guest", rid: "HA-ABC123", arrival: "2027-08-28", handled: 1 },
      { category: "cancellation", rid: "HA-ABC123", arrival: "2027-08-28", handled: 0 },
      { category: "payout", rid: null, arrival: null, handled: 0 }]);
  } finally { gmail.close(); }
});

test("VRBO guest messages stay unopened unless the owner turns them on", async () => {
  const gmail = await fakeGmail();
  await app.stop();
  app = await start({ GMAIL_ADDRESS: "house@example.com", GMAIL_APP_PASSWORD: 'app"pass', TEST_MAIL_SERVER: gmail.address });
  try {
    const mail = (from: string, subject: string, n: number) => `From: ${from}\r\nSubject: ${subject}\r\nMessage-ID: <w${n}@x>\r\nDate: Thu, 24 Dec 2026 10:00:00 -0500\r\n\r\nIs the house available?\r\n`;
    const vrbo = "sender@messages.homeaway.com";
    gmail.inbox.push(mail(vrbo, "Reservation from Pat: Aug 28 - Aug 31, 2027", 1), mail(vrbo, "Inquiry from Pat", 2), mail(vrbo, "Something new", 3),
      mail(vrbo, "Instant Booking from Pat: Aug 28 - Aug 31, 2027", 4), mail("robin@example.com", "Your lake house", 5));
    await app.tick();
    const { results } = await app.db.prepare("SELECT category FROM messages ORDER BY id").all();
    expect(results).toEqual([{ category: "booking" }, { category: "inquiry" }]);
    expect(gmail.commands.filter((x) => x.includes("BODY.PEEK[]")).map((x) => x.split(" ")[2])).toEqual(["4", "5"]);
    expect((await (await owner()).go("/owner/inbox")).text).toContain("Answer them on VRBO");
  } finally { gmail.close(); }
});

test("a wrong Gmail password is reported in plain words", async () => {
  const gmail = await fakeGmail();
  await app.stop();
  app = await start({ GMAIL_ADDRESS: "house@example.com", GMAIL_APP_PASSWORD: "wrong", TEST_MAIL_SERVER: gmail.address });
  try { await app.tick(); expect((await (await owner()).go("/owner/inbox")).text).toContain("Gmail refused to sign in"); } finally { gmail.close(); }
});

test("nothing is sent while sending is off", async () => {
  await new app.Browser().go("/request", ASK);
  const o = await owner();
  await o.go("/owner/bookings/1/decline", {});
  expect((await o.go("/owner/outbox")).text).toContain("Sending is off");
  expect((await row<{ status: string }>("SELECT status FROM outbox"))!.status).toBe("waiting");
  expect((await o.go("/owner/logout", {})).path).toBe("/owner/login");
  expect(PASSWORD.length).toBeGreaterThan(11);
});
