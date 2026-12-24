import { afterEach, beforeEach, expect, test } from "vitest";
import { parseCsv } from "../src/guests";
import { addDays, today } from "../src/util";
import { SITE, start, type App } from "./server";

let app: App;
beforeEach(async () => { app = await start(); });
afterEach(() => app.stop());

const A = addDays(today(), 90), B = addDays(A, 4);
const HEAD = "name,email,phone,other_emails,opted_out,source,arrival,departure,reservation_id,amount,notes\n";
const AMOUNTS = { rent: "800", cleaning: "150", security: "0", deposit: "475" };
const all = async <T>(q: string) => (await app.db.prepare(q).all<T>()).results;
const owner = async () => { const o = new app.Browser("198.51.100.9"); await o.login(); return o; };

test("importing past guests groups them, keeps edits and adds nothing twice", async () => {
  const o = await owner(), file = "\uFEFF" + HEAD +
    'Pat Lee,pat@example.com,+16035550100,,,vrbo,2025-07-01,2025-07-05,HA-ABC123,"1,200.50","Left early, ""fine"""\n' +
    "Pat Lee,PAT@example.com,,pat.lee@example.org,,vrbo,8/1/2026,8/5/2026,HA-ABC124,,\n" + // a spreadsheet changed these dates
    "Sam Lee,,603-555-0100,,,direct,2024-07-01,2024-07-05,,,\n" + // same phone and last name
    "Robin Roe,,603-555-0100,,yes,,,,,,Met at the dock\n" + // same phone, other name
    ",x@example.com,,,,,,,,,\nKim Poe,not-an-email,,,,,,,,,\nKim Poe,,,,,vrbo,2025-07-05,2025-07-01,,,\n";
  const r = await o.upload("/owner/guests/import", file);
  expect(r.text).toContain("Added 2 guests and 3 stays.");
  for (const x of ["Row 6: Enter a name.", "Row 7: This email", "Row 8: departure must be after arrival."]) expect(r.text).toContain(x);
  expect(await all("SELECT name, email, phone, other_emails, marketing, notes FROM guests ORDER BY id")).toEqual([
    { name: "Pat Lee", email: "pat@example.com", phone: "+16035550100", other_emails: "pat.lee@example.org", marketing: "unknown", notes: "" },
    { name: "Robin Roe", email: "", phone: "603-555-0100", other_emails: "", marketing: "opted_out", notes: "Met at the dock" }]);
  expect(await all("SELECT guest_id, arrival, cents, notes FROM stays ORDER BY id LIMIT 2")).toEqual([
    { guest_id: 1, arrival: "2025-07-01", cents: 120050, notes: 'Left early, "fine"' }, { guest_id: 1, arrival: "2026-08-01", cents: null, notes: "" }]);

  await o.go("/owner/guests/1", { name: "Patricia Lee", email: "pat@example.com", phone: "", other_emails: "", notes: "Great guests", marketing: "yes" });
  await o.go("/owner/guests/1/do-not-rent", { reason: "Broke the dock" });
  expect((await o.upload("/owner/guests/import", file)).text).toContain("Added 0 guests and 0 stays. Already here: 3 stays.");
  expect(await all("SELECT name, phone, notes, marketing, do_not_rent FROM guests WHERE id=1")).toEqual([{ name: "Patricia Lee", phone: "+16035550100", notes: "Great guests", marketing: "yes", do_not_rent: 1 }]);
  for (const bad of ["", "a,b\n1,2", HEAD + '"cut off']) expect((await o.upload("/owner/guests/import", bad)).status).toBe(400);
});

test("a do-not-rent guest is flagged to the owner, never to the guest", async () => {
  const o = await owner(), g = new app.Browser();
  await o.go("/owner/guests/new", { name: "Pat Lee", email: "pat@example.com", phone: "(603) 555-0100", other_emails: "old@example.com", notes: "", marketing: "yes" });
  expect((await o.go("/owner/guests/1/do-not-rent", { reason: " " })).status).toBe(400);
  await o.go("/owner/guests/1/do-not-rent", { reason: "Broke the dock" });

  const ask = { name: "Someone Else", email: "OLD@example.com", phone: "1", arrival: A, departure: B, adults: "2", children: "0" };
  const page = await g.go("/request", ask);
  expect(page.text).toContain("We have your request");
  expect(page.text).not.toMatch(/do not rent|dock/i);
  const seen = (await o.go("/owner/bookings/1")).text;
  expect(seen).toContain("same email as"); expect(seen).toContain("Broke the dock");
  expect((await o.go("/owner/bookings/1/approve", AMOUNTS)).status).toBe(400);
  expect((await app.nightsFor("vrbo")).spans).toEqual([]);
  expect((await o.go("/owner/bookings/1/approve", { ...AMOUNTS, allow_guest: "1" })).status).toBe(200);
  expect(await all("SELECT guest_id FROM bookings")).toEqual([{ guest_id: 1 }]);

  expect((await o.go("/owner/guests/mailing.csv")).text).not.toContain("pat@example.com");
  await o.go("/owner/guests/1/allow", {});
  expect((await o.go("/owner/guests/mailing.csv")).text).toContain("pat@example.com");
});

test("the owner books a stay, the guest signs, and both calendars get the dates", async () => {
  const o = await owner(), g = new app.Browser();
  await o.go("/owner/guests/new", { name: "Pat Lee", email: "pat@example.com" });
  expect((await o.go("/owner/bookings/new?guest=1")).text).toContain('value="pat@example.com"');
  const form = { guest: "1", name: "Pat Q Lee", email: "pat@example.com", phone: "", arrival: A, departure: addDays(A, 1), adults: "2", children: "0", pets: "" };
  expect((await o.go("/owner/bookings/new", { ...form, name: "Pat" })).status).toBe(400);
  const r = await o.go("/owner/bookings/new", form); // one night, under the site's minimum
  expect(r.path).toBe("/owner/bookings/1");
  await o.go("/owner/bookings/1/approve", AMOUNTS);
  for (const ch of ["airbnb", "vrbo"]) expect((await app.nightsFor(ch)).spans).toEqual([[A, addDays(A, 1)]]);

  const link = /<code>(https:[^<]+\/stay\/[^<]+)<\/code>/.exec((await o.go("/owner/bookings/1")).text)![1]!.replace(SITE, "");
  await app.db.prepare("UPDATE bookings SET hold_expires=?").bind(new Date(Date.now() + 36e5).toISOString().slice(0, 19) + "Z").run();
  const sha = /name="sha" value="(\w+)"/.exec((await g.go(link)).text)![1]!;
  expect((await g.go(link + "/sign", { signed_name: "Pat Q Lee", guests: "Pat", agree: "1", sha })).text).toContain("Your agreement is signed");
  const [b] = await all<{ hold_expires: string; guest_id: number }>("SELECT hold_expires, guest_id FROM bookings");
  expect(b!.guest_id).toBe(1);
  expect(b!.hold_expires > new Date(Date.now() + 5 * 864e5).toISOString()).toBe(true); // time for a mailed check
  await o.go("/owner/bookings/1/countersign", {});
  await o.go("/owner/bookings/1/payment", { amount: "475", method: "Check", reference: "101", received_on: today() });
  expect(await all("SELECT status FROM bookings")).toEqual([{ status: "confirmed" }]);

  // What we export can be imported again without copying the stay.
  const out = (await o.go("/owner/guests/export.csv")).text;
  expect(out).toContain(`Pat Lee,pat@example.com,,,,direct,${A}`);
  expect((await o.upload("/owner/guests/import", out)).text).toContain("Added 0 guests and 0 stays. Already here: 1 stay.");
});

test("guest pages: search, delete, and safe spreadsheet cells", async () => {
  const o = await owner();
  await o.go("/owner/guests/new", { name: "=HYPERLINK(1)", email: "a@example.com", phone: "+1 603 555 0100", notes: "100% kind" });
  await o.go("/owner/guests/new", { name: "<i>Bo</i>", email: "b@example.com" });
  const out = (await o.go("/owner/guests/export.csv")).text;
  expect(out).toContain("'=HYPERLINK(1),a@example.com,+1 603 555 0100");
  expect((await o.go("/owner/guests")).text).not.toContain("<i>Bo");
  const names = async (q: string) => [...(await o.go("/owner/guests?q=" + encodeURIComponent(q))).text.matchAll(/guests\/(\d)"/g)].map((m) => m[1]);
  expect([await names("100%"), await names("example"), await names("zzz")]).toEqual([["1"], ["2", "1"], []]);
  expect((await o.go("/owner/guests/1/remove", {})).status).toBe(404);
  await o.go("/owner/guests/1/remove", { sure: "1" });
  expect((await o.go("/owner/guests/1")).status).toBe(404);
  expect((await o.go("/owner/guests?show=constructor")).status).toBe(404);
});

test("reading CSV", () => {
  expect(parseCsv('a,"b, ""c""\nd"\r\ne,')).toEqual([["a", 'b, "c"\nd'], ["e", ""]]);
  expect(() => parseCsv('a,"b')).toThrow(/quoted/);
});
