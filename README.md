# Direct Stay

Take bookings for your own vacation rental on your own website, and keep the calendar in step with Airbnb and VRBO. It runs in your own Cloudflare account. One house, one owner.

A free tool from [Loomforth](https://loomforth.ai). MIT license.

## What it does

- **Public site.** Photos, open dates, price estimates and a request form. Every price is called an estimate until you and the guest have both signed the agreement, and you check the amounts before the agreement goes out.
- **Mailing list.** Visitors can join, and confirm by email. The app records when each person agreed and to what wording, and gives everyone a private link to stop.
- **Spam protection.** Cloudflare Turnstile on both public forms, plus rate limits.
- **Bookings.** You approve a request, the guest signs your agreement online, you countersign and record the deposit, and the booking is confirmed. Approving holds the dates. Holds that nobody pays for end on their own.
- **Contracts.** For a stay you agreed by phone or email, start the booking yourself. The app fills in your contract and gives the guest a private link to sign. The dates go on your calendar links as soon as you approve. Signing restarts the hold, so a mailed check has time to arrive.
- **Guest list.** Past stays, notes and a do-not-rent mark that warns you when that person asks to book. Import and download it as CSV.
- **Calendars.** It reads your Airbnb and VRBO calendar links every 15 minutes and gives each site a link back. It checks both again before you approve, and warns you about double bookings.
- **Gmail.** It reads the house inbox without marking anything read, sorts booking emails from inquiries, and drafts a reply with the price when the dates are free. It skips VRBO guest messages unless you turn them on.
- **Lodging tax.** Totals by month for direct stays.

## What it doesn't do

- **Take cards.** Guests pay by check or transfer, and you record it.
- **Send marketing.** You can download a mailing list without do-not-rent guests and people who opted out. It has a column with each person's private stop link, so put that link in every email. Before you email guests who came through Airbnb or VRBO, check that site's terms. In the US, the CAN-SPAM Act requires a way to opt out and your postal address in marketing email.
- **Sync instantly.** Airbnb says it checks calendar links about every 3 hours. A stay booked in that gap can still collide, so press refresh on both sites after you approve one.
- **Use Airbnb's or VRBO's private APIs.** It can't change prices there or answer their messages.
- **Act on email.** Emails are sorted and flagged. They never change a booking or the calendar.
- **Give legal or tax advice.** The sample agreement is a placeholder.

## Try it on your own computer

You need Docker. Make a file named `.env` in this folder:

```
ADMIN_PASSWORD=at least twelve characters
PROPERTY_DIR=./example-property
```

Then run `docker compose up --build` and open http://localhost:8787. The owner pages are at http://localhost:8787/owner. Only your computer can reach it. Gmail is off, so messages wait in the **Outbox** and nobody is emailed. To try joining the mailing list, open the link from the message there. The spam check uses Cloudflare's test keys, which let everyone through. Leave the calendar links in **Settings** empty while you look around.

Bookings and guests are kept until you run `docker compose down -v`, which deletes them. After you change your property folder, run `docker compose restart`.

## Put it live

You need a Cloudflare account and Node 22 or later.

1. Copy `example-property` to `property` and edit `property.toml`, `agreement.md` and `photos/`. Git ignores `property`. To keep it in its own private repository, put it anywhere and set `PROPERTY_DIR`.
2. Deploy. The first run creates the database and writes its id into `wrangler.jsonc`.
   ```
   npm install
   npx wrangler login
   npm run deploy
   npx wrangler secret put ADMIN_PASSWORD
   ```
   Use at least 12 characters. The site stays closed until this is set.
3. Open `/owner`, sign in and fill in **Settings**. Requests open once the required settings are there.
4. Paste your Airbnb and VRBO calendar links into **Settings**. Then copy the links on the **Calendar** page into each site. Each site has its own link; don't swap them. On VRBO both are under **Calendar > Settings > Availability > Connect calendars**. A calendar link works like a password, so don't publish it.
5. To use your own domain, add it in Cloudflare under the Worker's **Settings > Domains & Routes**. If you switch domains later, give both sites the new calendar links.

Cloudflare's free plan allows 10 ms of processing per request, which long emails may exceed. If the logs show CPU limit errors, use the paid Workers plan.

### Stop spam

1. In Cloudflare, open **Turnstile** and add a widget for your domain.
2. Put its site key in `TURNSTILE_SITE_KEY` in `wrangler.jsonc`, run `npx wrangler secret put TURNSTILE_SECRET_KEY`, and deploy.

Until both are set, the forms work without the check and the owner page warns you. If Cloudflare can't be reached, the forms refuse to send rather than let bots in.

### Connect Gmail

1. Turn on 2-Step Verification for the house account and create an [app password](https://support.google.com/accounts/answer/185833). Google recommends its own sign-in over app passwords, and an app password opens the whole mailbox, so use an account that holds only house mail.
2. Set `GMAIL_ADDRESS` in `wrangler.jsonc`, run `npx wrangler secret put GMAIL_APP_PASSWORD`, and deploy.
3. Messages wait in the **Outbox** until you set `SEND_EMAIL` to `"true"`. The mailing list needs this on, because people confirm by email. After that, approving, confirming, declining or cancelling a booking emails the guest right away.

Gmail is optional; the calendars and bookings work without it.

**VRBO guest messages are off by default.** Section 14.1 of VRBO's [host terms](https://www.vrbo.com/lp/b/host-terms-of-service) restricts monitoring guest communications with automatic tools. It doesn't say whether that covers VRBO's emails in your own mailbox. Until you turn this on, the app looks only at the sender and subject of VRBO mail. It opens booking, cancellation and payout notices, and leaves everything else unopened. Read the terms, ask VRBO if you're unsure, and decide for yourself. To turn it on, set `READ_VRBO_MESSAGES` to `"true"` in `wrangler.jsonc` and deploy. Messages skipped before then stay skipped. Calendar sync and mail from direct guests work either way.

This app never signs in to VRBO or Airbnb.

## Help with VRBO

`.claude/skills/vrbo-host` is a skill for [Claude Code](https://claude.com/claude-code). Open this folder in Claude Code and ask where a VRBO setting is, how to connect calendars, or what a stay really cost in fees. You do the clicking; it guides.

## Bring in past guests

Open **Guests > Import** and choose a CSV file with one row per stay. Only `name` is required:

```
name,email,phone,other_emails,opted_out,source,arrival,departure,reservation_id,amount,notes
Robin Example,robin@example.com,+16035550111,,,vrbo,2026-08-27,2026-08-30,HA-ABC123,1200,Left it spotless
```

Rows with the same email, or the same phone and last name, become one guest. Importing a file again adds nothing twice and never overwrites your edits. Guest data lives only in your own database. Keep the file out of any repository.

## Work on it

```
cp .dev.vars.example .dev.vars
npm install
npm run dev      # http://localhost:8787
npm test         # runs the built Worker in Cloudflare's local runtime
```

| Where | What |
|---|---|
| `src/calendar.ts` | Calendar sync, and why it ignores echoes |
| `src/bookings.ts` | Booking rules, holds, signing, refunds |
| `src/guests.ts` | Guest list, do-not-rent checks, CSV |
| `src/captcha.ts` | Spam check on the public forms |
| `src/mail/` | Gmail reading, sorting and sending |
| `src/views/` | Pages |
| `.claude/skills/` | Notes for Claude Code on helping a VRBO host |
| `scripts/build-property.mjs` | Turns the property folder into code |

A new calendar source, such as a booking webhook, only needs to write events to the `channels` table.
