CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE guests (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
  other_emails TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
  marketing TEXT NOT NULL DEFAULT 'unknown' CHECK (marketing IN ('unknown','yes','opted_out')),
  do_not_rent INTEGER NOT NULL DEFAULT 0, do_not_rent_reason TEXT NOT NULL DEFAULT '', do_not_rent_at TEXT,
  created_at TEXT NOT NULL);
-- Stays from before this app, or booked elsewhere. Direct stays made here are in bookings.
CREATE TABLE stays (
  id INTEGER PRIMARY KEY, guest_id INTEGER NOT NULL REFERENCES guests(id), source TEXT NOT NULL,
  arrival TEXT NOT NULL, departure TEXT NOT NULL CHECK (departure > arrival),
  reservation_id TEXT NOT NULL DEFAULT '', cents INTEGER, notes TEXT NOT NULL DEFAULT '');
CREATE INDEX stays_guest ON stays(guest_id);
CREATE TABLE bookings (
  id INTEGER PRIMARY KEY, token TEXT UNIQUE NOT NULL, guest_id INTEGER REFERENCES guests(id),
  status TEXT NOT NULL CHECK (status IN
    ('requested','approved','signed','confirmed','declined','cancelled','expired')),
  name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NOT NULL,
  arrival TEXT NOT NULL, departure TEXT NOT NULL CHECK (departure > arrival),
  adults INTEGER NOT NULL, children INTEGER NOT NULL, pets TEXT NOT NULL, message TEXT NOT NULL,
  marketing_ok INTEGER NOT NULL DEFAULT 0,
  rent_cents INTEGER NOT NULL, cleaning_cents INTEGER NOT NULL,
  security_cents INTEGER NOT NULL, deposit_cents INTEGER NOT NULL,
  hold_expires TEXT, registered_guests TEXT NOT NULL DEFAULT '',
  agreement_html TEXT, agreement_sha TEXT, signed_name TEXT, signed_at TEXT, signed_ip TEXT,
  owner_signed_name TEXT, owner_signed_at TEXT, id_checked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL);
CREATE INDEX bookings_guest ON bookings(guest_id);
CREATE INDEX bookings_dates ON bookings(status, arrival, departure);
CREATE TABLE payments (
  id INTEGER PRIMARY KEY, booking_id INTEGER NOT NULL REFERENCES bookings(id),
  cents INTEGER NOT NULL, method TEXT NOT NULL, reference TEXT NOT NULL, received_on TEXT NOT NULL);
CREATE INDEX payments_booking ON payments(booking_id);
CREATE TABLE audit (id INTEGER PRIMARY KEY, booking_id INTEGER NOT NULL REFERENCES bookings(id),
  at TEXT NOT NULL, what TEXT NOT NULL);
CREATE INDEX audit_booking ON audit(booking_id);
CREATE TABLE blocks (id INTEGER PRIMARY KEY, start TEXT NOT NULL, end TEXT NOT NULL CHECK (end > start),
  reason TEXT NOT NULL);
-- events: what the channel told us. exported: night -> when we last told the channel about it.
CREATE TABLE channels (name TEXT PRIMARY KEY, last_attempt TEXT, last_ok TEXT, error TEXT,
  events TEXT NOT NULL DEFAULT '[]', exported TEXT NOT NULL DEFAULT '{}');
INSERT INTO channels(name) VALUES ('airbnb'), ('vrbo');
CREATE TABLE messages (
  id INTEGER PRIMARY KEY, message_id TEXT UNIQUE NOT NULL, from_name TEXT NOT NULL, from_addr TEXT NOT NULL,
  verified INTEGER NOT NULL, subject TEXT NOT NULL, date TEXT NOT NULL, body TEXT NOT NULL,
  category TEXT NOT NULL, reservation_id TEXT, arrival TEXT, departure TEXT,
  booking_id INTEGER REFERENCES bookings(id), handled INTEGER NOT NULL DEFAULT 0);
CREATE INDEX messages_open ON messages(handled, category, date);
CREATE TABLE mailbox (id INTEGER PRIMARY KEY CHECK (id = 1), uidvalidity INTEGER, last_uid INTEGER NOT NULL DEFAULT 0,
  last_ok TEXT, error TEXT);
INSERT INTO mailbox(id) VALUES (1);
CREATE TABLE outbox (
  id INTEGER PRIMARY KEY, booking_id INTEGER REFERENCES bookings(id), to_addr TEXT NOT NULL,
  subject TEXT NOT NULL, body TEXT NOT NULL, in_reply_to TEXT, status TEXT NOT NULL DEFAULT 'waiting',
  error TEXT, created_at TEXT NOT NULL, sent_at TEXT);
CREATE TABLE attempts (key TEXT NOT NULL, at TEXT NOT NULL);
CREATE INDEX attempts_key ON attempts(key, at);
