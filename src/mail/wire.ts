/** Just enough IMAP and SMTP to read an inbox without changing it and to send one plain message. */
import { connect } from "cloudflare:sockets";
import type { Env } from "../util";

/** Text safe to show and store: it never contains credentials. */
export class MailError extends Error {}

class Line {
  private buf = new Uint8Array(0);
  private reader; private writer; private timer; private late = false;
  constructor(private socket: Socket, seconds: number) {
    this.reader = socket.readable.getReader();
    this.writer = socket.writable.getWriter();
    this.timer = setTimeout(() => { this.late = true; void this.close(); }, seconds * 1000);
  }
  private async more() {
    let r;
    try { r = await this.reader.read(); } catch { r = { done: true as const, value: undefined }; }
    if (r.done || !r.value) throw new MailError(this.late ? "Gmail took too long" : "Gmail closed the connection");
    const next = new Uint8Array(this.buf.length + r.value.length);
    next.set(this.buf); next.set(r.value, this.buf.length);
    this.buf = next;
  }
  async take(n: number): Promise<Uint8Array> {
    if (this.buf.length < n) { // collect chunks first, so a big message isn't copied over and over
      const chunks = [this.buf]; let size = this.buf.length;
      this.buf = new Uint8Array(0);
      while (size < n) { await this.more(); chunks.push(this.buf); size += this.buf.length; this.buf = new Uint8Array(0); }
      const all = new Uint8Array(size); let at = 0;
      for (const c of chunks) { all.set(c, at); at += c.length; }
      this.buf = all;
    }
    const out = this.buf.slice(0, n);
    this.buf = this.buf.slice(n);
    return out;
  }
  async line(): Promise<string> {
    for (let from = 0; ;) {
      const i = this.buf.indexOf(10, from);
      if (i >= 0) return new TextDecoder().decode(await this.take(i + 1)).replace(/\r?\n$/, "");
      if (this.buf.length > 1e6) throw new MailError("Unexpected reply from Gmail");
      from = this.buf.length;
      await this.more();
    }
  }
  write(s: string) { return this.writer.write(new TextEncoder().encode(s)); }
  async close() { clearTimeout(this.timer); await this.socket.close().catch(() => {}); }
}

function open(env: Env, hostname: string, port: number, seconds: number): Line {
  if (env.TEST_MAIL_SERVER) {
    const [h, p] = env.TEST_MAIL_SERVER.split(":");
    return new Line(connect({ hostname: h!, port: Number(p) + (port === 465 ? 1 : 0) }), seconds);
  }
  return new Line(connect({ hostname, port }, { secureTransport: "on", allowHalfOpen: false }), seconds);
}
const password = (env: Env) => env.GMAIL_APP_PASSWORD!.replace(/\s/g, "");

export interface Box { uidvalidity: number; uids: number[]; fetch: (uid: number) => Promise<Uint8Array | null>; heading: (uid: number) => Promise<Uint8Array | null> }

/** Opens the inbox read-only, finds mail since a day (given as 24-Dec-2026), and hands it to `use`. */
export async function withInbox<T>(env: Env, since: string, use: (box: Box) => Promise<T>): Promise<T> {
  const c = open(env, "imap.gmail.com", 993, 60);
  let n = 0;
  const command = async (text: string, what: string) => {
    const tag = `a${++n}`, lines: string[] = [], literals: Uint8Array[] = [];
    await c.write(`${tag} ${text}\r\n`);
    for (;;) {
      const l = await c.line();
      if (l.startsWith(tag + " ")) {
        if (!l.startsWith(tag + " OK")) throw new MailError(`Gmail refused to ${what}`);
        return { lines, literals };
      }
      const lit = /\{(\d+)\}$/.exec(l);
      if (lit) {
        if (Number(lit[1]) > 1e6) throw new MailError("Unexpected reply from Gmail");
        literals.push(await c.take(Number(lit[1])));
      }
      lines.push(l);
    }
  };
  const quoted = (s: string) => `"${s.replace(/[\r\n]/g, "").replace(/[\\"]/g, "\\$&")}"`;
  try {
    await c.line();
    await command(`LOGIN ${quoted(env.GMAIL_ADDRESS!)} ${quoted(password(env))}`, "sign in");
    const box = await command("EXAMINE INBOX", "open the inbox"); // EXAMINE is IMAP's read-only open
    const uidvalidity = Number(/UIDVALIDITY (\d+)/.exec(box.lines.join("\n"))?.[1] ?? 0);
    const found = await command(`UID SEARCH SINCE ${since}`, "search the inbox");
    const uids = found.lines.filter((l) => l.startsWith("* SEARCH")).flatMap((l) => l.split(" ").slice(2).map(Number)).filter(Boolean).sort((a, b) => a - b);
    const out = await use({ uidvalidity, uids,
      fetch: async (uid) => (await command(`UID FETCH ${uid} (BODY.PEEK[]<0.200000>)`, "read a message")).literals[0] ?? null,
      heading: async (uid) => (await command(`UID FETCH ${uid} (BODY.PEEK[HEADER.FIELDS (FROM SUBJECT)])`, "read a message")).literals[0] ?? null });
    await c.write("z LOGOUT\r\n").catch(() => {});
    return out;
  } finally { await c.close(); }
}

const b64 = (s: string) => { let t = ""; for (const b of new TextEncoder().encode(s)) t += String.fromCharCode(b); return btoa(t); };

export async function sendMail(env: Env, m: { to: string; subject: string; body: string; inReplyTo?: string | null }): Promise<void> {
  const ok = /^[^\s<>",;:\\()\[\]]+@[^\s<>",;:\\()\[\]]+$/;
  const from = env.GMAIL_ADDRESS!;
  if (!ok.test(m.to) || !ok.test(from)) throw new MailError("The address isn't valid");
  const head = [`From: ${from}`, `To: ${m.to}`, `Subject: =?UTF-8?B?${b64(m.subject.replace(/[\r\n]+/g, " ").slice(0, 200))}?=`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`, `Message-ID: <${crypto.randomUUID()}@${from.split("@")[1]}>`,
    "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64"];
  if (m.inReplyTo && /^<[^<>\s]+>$/.test(m.inReplyTo)) head.push(`In-Reply-To: ${m.inReplyTo}`, `References: ${m.inReplyTo}`);
  const c = open(env, "smtp.gmail.com", 465, 30);
  const expect = async (code: string, what: string) => {
    for (;;) {
      const l = await c.line();
      if (!l.startsWith(code)) throw new MailError(`Gmail refused ${what}`);
      if (l[3] !== "-") return;
    }
  };
  try {
    await expect("220", "the connection");
    await c.write("EHLO direct-stay\r\n"); await expect("250", "the connection");
    await c.write(`AUTH PLAIN ${b64(`\0${from}\0${password(env)}`)}\r\n`); await expect("235", "the sign-in");
    await c.write(`MAIL FROM:<${from}>\r\n`); await expect("250", "the sender");
    await c.write(`RCPT TO:<${m.to}>\r\n`); await expect("250", "the recipient");
    await c.write("DATA\r\n"); await expect("354", "the message");
    // Base64 lines never start with a dot, so SMTP's dot rule can't bite.
    await c.write(head.join("\r\n") + "\r\n\r\n" + b64(m.body.replace(/\r?\n/g, "\r\n")).replace(/.{76}/g, "$&\r\n") + "\r\n.\r\n");
    await expect("250", "the message");
    await c.write("QUIT\r\n").catch(() => {});
  } finally { await c.close(); }
}
