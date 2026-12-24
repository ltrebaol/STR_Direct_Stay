import { expect, test } from "vitest";
import { parseIcs } from "../src/calendar";
import { classify, findDates, htmlToText, reservationId } from "../src/mail/sort";
import { clean, nightlyRate, parseSeasons, seasonFor } from "../src/settings";
import { cents, isDay } from "../src/util";

test.each([
  ["Jul 17 - 24, 2027", ["2027-07-17", "2027-07-24"]],
  ["July 28 to August 4, 2027", ["2027-07-28", "2027-08-04"]],
  ["Dec 29, 2026 - Jan 2, 2027", ["2026-12-29", "2027-01-02"]],
  ["Dec 29 - Jan 2, 2027", ["2026-12-29", "2027-01-02"]],
  ["is June 5th through June 9th open", ["2027-06-05", "2027-06-09"]],
  ["7/17/2027 - 7/24/27", ["2027-07-17", "2027-07-24"]],
  ["8/1-8/8", ["2027-08-01", "2027-08-08"]],
  ["2027-07-17 to 2027-07-24", ["2027-07-17", "2027-07-24"]],
  ["Feb 30 - Mar 2, 2027", null], ["call 603-555-0100", null], ["we are a party of 8", null], ["Jul 24 - 17, 2027", null],
])("dates in %s", (text, want) => expect(findDates(text, "2026-12-24")).toEqual(want));

test.each([
  ["sender@messages.homeaway.com", "Instant Booking from Pat: Jul 17 - Jul 24, 2027", "booking"],
  ["sender@messages.homeaway.com", "Reservation from Pat: Aug 27 - Aug 30, 2027 - Vrbo #1234567", "guest"],
  ["sender@messages.homeaway.com", "Inquiry from Pat Review: Aug 27 - Aug 30, 2027 - Vrbo #1234567", "inquiry"],
  ["sender@messages.homeaway.com", "Booking canceled by traveler: Pat, Reservation HA-ABC123", "cancellation"],
  ["vrbo@partners.expediagroup.com", "Your reservation HA-ABC123 was canceled at Property 1234567", "cancellation"],
  ["sender@messages.homeaway.com", "Refund for canceled items", "platform"],
  ["noreply@payment.homeaway.com", "Vrbo Online Payments - Deposit statement for Vrbo", "payout"],
  ["automated@airbnb.com", "Reservation confirmed - Pat arrives Jul 17", "booking"],
  ["x@vrbo.com", "Your reservation HA-ABC123 was cancelled", "cancellation"],
  ["a@airbnb.com", "We sent a payout of $900", "payout"],
  ["x@vrbo.com", "Inquiry from Pat", "inquiry"],
  ["x@vrbo.com.evil.net", "Reservation confirmed", "other"],
  ["pat@example.com", "Is your lake house available in July?", "inquiry"],
])("%s: %s", (addr, subject, want) => expect(classify({ addr, subject, body: "", bulk: false, knownGuest: false })).toBe(want));

test("reservation numbers", () => {
  expect(reservationId("Reservation from Pat", "Hello", '<a href="https://x/HA-ABC123?y">')).toBe("HA-ABC123");
  expect(reservationId("none", "HA-abc")).toBeNull();
});

test("calendar files", () => {
  const head = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;TZID=\"A:B\":20270710T160000\r\n", tail = "SUMMARY:Reserved - J\r\n ane\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
  expect(parseIcs(head + tail)).toEqual([{ start: "2027-07-10", end: "2027-07-11", summary: "Reserved - Jane", reservation: true }]);
  for (const bad of ["", "<html>sign in</html>", head]) expect(() => parseIcs(bad)).toThrow();
});

test("settings are checked", () => {
  for (const u of ["https://evil.com/airbnb.com.ics", "http://www.airbnb.com/x.ics", "https://airbnb.com.evil.com/x"]) expect(() => clean("airbnb_url", u)).toThrow();
  expect(clean("vrbo_url", "webcal://www.vrbo.com/icalendar/a.ics")).toBe("https://www.vrbo.com/icalendar/a.ics");
  expect(() => parseSeasons("Summer, 06-01, 08-31, 500, 3")).toThrow(/No season covers/);
  const s = parseSeasons("Winter, 11-01, 04-14, 300, 2\nRest, 01-01, 12-31, 400, 2");
  expect(["2027-04-14", "2027-04-15", "2027-12-31"].map((d) => seasonFor(s, d)!.rate)).toEqual([300, 400, 300]);
});

test("weekend prices cover Friday and Saturday nights", () => {
  const s = parseSeasons("Winter, 11-01, 04-14, 300, 2, 450\nRest, 01-01, 12-31, 400, 2");
  // 2027-01-07 is a Thursday; 2027-07-09 is a Friday in a season without a weekend price.
  expect(["2027-01-07", "2027-01-08", "2027-01-09", "2027-01-10", "2027-07-09"].map((d) => nightlyRate(s, d))).toEqual([300, 450, 450, 300, 400]);
  expect(() => parseSeasons("All, 01-01, 12-31, 400, 2, 0")).toThrow(/not understood/);
});

test("small parsers", () => {
  expect([cents("$1,750.5", "x"), cents("0.01", "x")]).toEqual([175050, 1]);
  for (const bad of ["-5", "1.234", "", "1e3"]) expect(() => cents(bad, "x")).toThrow();
  expect([isDay("2027-02-29"), isDay("2028-02-29"), isDay("2027-13-01")]).toEqual([false, true, false]);
  expect(htmlToText("<style>x{}</style><b>Jul&nbsp;17</b>&#8212;ok")).toContain("Jul 17");
});
