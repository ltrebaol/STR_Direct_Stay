// Starts the app inside the Docker container, on Cloudflare's local runtime. Gmail isn't connected here.
import { spawn, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const password = process.env.ADMIN_PASSWORD ?? "";
if (password.length < 12) { console.error("Set ADMIN_PASSWORD to at least 12 characters."); process.exit(1); }
const vars = { ADMIN_PASSWORD: password, GMAIL_ADDRESS: "", GMAIL_APP_PASSWORD: "", SEND_EMAIL: "false", READ_VRBO_MESSAGES: "false",
  // Cloudflare's public test keys: the check shows on the forms and lets everyone through.
  TURNSTILE_SITE_KEY: "1x00000000000000000000AA", TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA" };
writeFileSync(".dev.vars", Object.entries(vars).map(([k, v]) => `${k}=${JSON.stringify(v)}\n`).join(""), { mode: 0o600 });

const run = (...args) => { const r = spawnSync("npx", args, { stdio: "inherit" }); if (r.status !== 0) process.exit(r.status ?? 1); };
if (spawnSync("node", ["scripts/build-property.mjs"], { stdio: "inherit" }).status !== 0) process.exit(1);
run("wrangler", "d1", "migrations", "apply", "DB", "--local", "--persist-to", "/data");

const port = 8787;
const app = spawn("npx", ["wrangler", "dev", "--ip", "0.0.0.0", "--port", String(port), "--persist-to", "/data", "--show-interactive-dev-session=false"], { stdio: "inherit" });
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => app.kill(s));
app.on("exit", (code) => process.exit(code ?? 0));
// Cloudflare runs this job every 15 minutes. The local runtime waits to be asked.
setInterval(() => fetch(`http://127.0.0.1:${port}/cdn-cgi/local/scheduled`).catch(() => {}), 15 * 60_000);
