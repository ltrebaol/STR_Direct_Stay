-- The private link where a guest turns marketing emails on or off.
ALTER TABLE guests ADD COLUMN mail_token TEXT NOT NULL DEFAULT '';
CREATE INDEX guests_mail_token ON guests(mail_token);
-- When and how each person agreed to marketing emails, or said no, and the words they saw.
CREATE TABLE consents (
  id INTEGER PRIMARY KEY, guest_id INTEGER NOT NULL REFERENCES guests(id), at TEXT NOT NULL,
  marketing TEXT NOT NULL, how TEXT NOT NULL, wording TEXT NOT NULL DEFAULT '');
CREATE INDEX consents_guest ON consents(guest_id);
-- People who filled in the form and haven't confirmed by email yet.
CREATE TABLE signups (token TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, wording TEXT NOT NULL, at TEXT NOT NULL);
