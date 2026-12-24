/** Runs the built Worker in Cloudflare's own runtime, with stand-ins for Airbnb, VRBO and Gmail. */
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";

export const PASSWORD = "correct horse battery";
export const SITE = "https://stay.example";
export const FEEDS = { airbnb: "https://www.airbnb.com/calendar/ical/1.ics?s=x", vrbo: "https://www.vrbo.com/icalendar/a.ics" };

export function ics(...events: [string, string, string][]) {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", ...events.flatMap(([a, b, s], i) => ["BEGIN:VEVENT", `UID:${i}`, `DTSTART;VALUE=DATE:${a.replaceAll("-", "")}`, `DTEND;VALUE=DATE:${b.replaceAll("-", "")}`, `SUMMARY:${s}`, "END:VEVENT"]), "END:VCALENDAR", ""].join("\r\n");
}

/** Plain-text stand-ins: IMAP on a port, SMTP on the next one. */
export async function fakeGmail() {
  const inbox: string[] = [], commands: string[] = [], sent: string[] = [];
  const imap = createServer((s) => {
    s.write("* OK ready\r\n");
    let buf = "";
    s.on("error", () => {}).on("data", (d) => {
      buf += d;
      for (let i; (i = buf.indexOf("\r\n")) >= 0;) {
        const l = buf.slice(0, i); buf = buf.slice(i + 2);
        const [tag, ...rest] = l.split(" "), cmd = rest.join(" ");
        commands.push(cmd);
        if (cmd.startsWith("LOGIN") && !cmd.includes('"app\\"pass"')) { s.write(`${tag} NO bad\r\n`); continue; }
        if (cmd.startsWith("EXAMINE")) s.write(`* ${inbox.length} EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\n`);
        if (cmd.startsWith("UID SEARCH")) s.write(`* SEARCH ${inbox.map((_, n) => n + 1).join(" ")}\r\n`);
        const f = /^UID FETCH (\d+)/.exec(cmd);
        if (f) { const whole = inbox[Number(f[1]) - 1]!, m = Buffer.from(cmd.includes("HEADER.FIELDS") ? (whole.split("\r\n\r\n")[0]!.match(/^(From|Subject): .*$/gm) ?? []).join("\r\n") + "\r\n\r\n" : whole); s.write(`* ${f[1]} FETCH (UID ${f[1]} BODY[]<0> {${m.length}}\r\n`); s.write(m.subarray(0, 9)); s.write(m.subarray(9)); s.write(")\r\n"); }
        s.write(`${tag} OK done\r\n`);
      }
    });
  });
  const smtp = createServer((s) => {
    s.write("220 hi\r\n");
    let buf = "", data = false;
    s.on("error", () => {}).on("data", (d) => {
      buf += d;
      if (data) { if (!buf.endsWith("\r\n.\r\n")) return; sent.push(buf); buf = ""; data = false; s.write("250 ok\r\n"); return; }
      for (let i; (i = buf.indexOf("\r\n")) >= 0;) {
        const l = buf.slice(0, i); buf = buf.slice(i + 2);
        if (l.startsWith("EHLO")) s.write("250-hello\r\n250 AUTH PLAIN\r\n");
        else if (l.startsWith("AUTH")) s.write("235 ok\r\n");
        else if (l === "DATA") { data = true; s.write("354 go\r\n"); }
        else s.write("250 ok\r\n");
      }
    });
  });
  const listen = (x: Server, port: number) => new Promise<void>((ok, no) => x.once("error", no).listen(port, "127.0.0.1", ok));
  let port = 0;
  for (;;) { port = 20000 + Math.floor(Math.random() * 20000); try { await listen(imap, port); await listen(smtp, port + 1); break; } catch { imap.close(); } }
  return { address: `127.0.0.1:${port}`, inbox, commands, sent, close: () => { imap.close(); smtp.close(); } };
}

export async function start(env: Record<string, string> = {}) {
  const feeds: Record<string, string | number> = { [FEEDS.airbnb]: ics(), [FEEDS.vrbo]: ics() };
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, scriptPath: "dist/index.js", compatibilityDate: "2026-12-01", d1Databases: ["DB"],
    bindings: { ADMIN_PASSWORD: PASSWORD, SEND_EMAIL: "false", ...env },
    outboundService: (r: { url: string }) => { const f = feeds[r.url]; return new Response(typeof f === "string" ? f : "no", { status: typeof f === "string" ? 200 : f ?? 404 }) as never; },
  }));
  const db = await mf.getD1Database("DB");
  for (const f of readdirSync("migrations").sort()) for (const q of readFileSync(`migrations/${f}`, "utf8").replace(/^--.*$/gm, "").split(";")) if (q.trim()) await db.prepare(q).run();
  const setup = { owner_name: "Olive Owner", contact_email: "o@example.com", payment_instructions: "Mail a check.", tax_rate_percent: "8.5", max_overnight: "8", airbnb_url: FEEDS.airbnb, vrbo_url: FEEDS.vrbo };
  const set = (o: Record<string, string>) => db.batch(Object.entries(o).map(([k, v]) => db.prepare("INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(k, v)));
  await set(setup);

  class Browser {
    jar = new Map<string, string>();
    constructor(readonly ip = "203.0.113.1") {}
    async go(path: string, form?: Record<string, string>, headers: Record<string, string> = {}) {
      let method = form ? "POST" : "GET", body = form && new URLSearchParams(form).toString();
      for (let i = 0; i < 5; i++) {
        const r = await mf.dispatchFetch(SITE + path, { method, body, redirect: "manual", headers: { "CF-Connecting-IP": this.ip, Cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "),
          ...(form ? { Origin: SITE, "Content-Type": "application/x-www-form-urlencoded" } : {}), ...headers } });
        for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(";")[0]!.split(/=(.*)/s) as [string, string]; /max-age=0/i.test(c) ? this.jar.delete(k) : this.jar.set(k, v); }
        const to = r.headers.get("Location");
        if (!to) return { status: r.status, path, text: await r.text(), headers: r.headers };
        path = to; method = "GET"; body = undefined; headers = {};
      }
      throw new Error("too many redirects");
    }
    /** Sends a file the way a browser's form does. */
    async upload(path: string, text: string) {
      const line = "----form", body = `--${line}\r\nContent-Disposition: form-data; name="file"; filename="g.csv"\r\nContent-Type: text/csv\r\n\r\n${text}\r\n--${line}--\r\n`;
      const r = await mf.dispatchFetch(SITE + path, { method: "POST", body, headers: { Origin: SITE, Cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), "Content-Type": `multipart/form-data; boundary=${line}` } });
      return { status: r.status, text: await r.text() };
    }
    login = () => this.go("/owner/login", { password: PASSWORD });
  }
  const tick = async () => { const w = await mf.getWorker(); await w.scheduled({ cron: "*/15 * * * *" }); };
  const nightsFor = async (ch: string) => {
    const t = await db.prepare("SELECT value FROM settings WHERE key='feed_token'").first<string>("value");
    const text = (await new Browser().go(`/calendar/${ch}/${t}.ics`)).text;
    return { text, spans: [...text.matchAll(/DTSTART;VALUE=DATE:(\d+)\r\nDTEND;VALUE=DATE:(\d+)/g)].map((m) => [m[1]!, m[2]!].map((x) => x.replace(/(....)(..)(..)/, "$1-$2-$3"))) };
  };
  return { mf, db, feeds, set, Browser, tick, nightsFor, stop: () => mf.dispose() };
}
export type App = Awaited<ReturnType<typeof start>>;
