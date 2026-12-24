// Turns the property folder into code and static files the Worker can use.
// Folder used: PROPERTY_DIR, else ./property, else ./example-property.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { marked } from "marked";
import { parse } from "smol-toml";

const PLACEHOLDERS = ["guest_name", "arrival", "departure", "nights", "rent", "cleaning", "security", "subtotal", "total",
  "deposit", "balance", "balance_due", "owner_name", "contact_email", "contact_phone", "payment_instructions",
  "max_overnight", "max_persons", "max_vehicles", "min_age", "late_checkout_per_hour"];

const dir = process.env.PROPERTY_DIR ?? (existsSync("property") ? "property" : "example-property");
const raw = parse(readFileSync(join(dir, "property.toml"), "utf8"));
const fail = (why) => { console.error(`${dir}: ${why}`); process.exit(1); };
for (const k of ["name", "place", "headline", "intro"]) if (!raw[k]) fail(`property.toml needs "${k}"`);

const agreement = readFileSync(join(dir, "agreement.md"), "utf8");
for (const [, k] of agreement.matchAll(/\{\{\s*(.*?)\s*\}\}/g)) if (!PLACEHOLDERS.includes(k)) fail(`agreement.md uses an unknown placeholder: ${k}`);

const p = {
  name: raw.name, place: raw.place, headline: raw.headline, intro: raw.intro, hero: raw.hero ?? "",
  facts: raw.facts ?? [], sections: raw.sections ?? [], gallery: raw.gallery ?? [], rules: raw.rules ?? [],
  license_label: raw.license_label ?? "Rental license number", license_required: raw.license_required ?? false,
  tax_name: raw.tax_name ?? "lodging tax", timezone: raw.timezone ?? "America/New_York",
  checkin: raw.checkin ?? "4:00 PM", checkout: raw.checkout ?? "10:00 AM",
  cancellation: [...(raw.cancellation ?? [])].sort((a, b) => b.days - a.days),
  settings: Object.fromEntries(Object.entries(raw.settings ?? {}).map(([k, v]) => [k, String(v).trim()])),
  agreement: marked.parse(agreement),
};
new Intl.DateTimeFormat("en", { timeZone: p.timezone }); // throws on a bad name
for (const f of [p.hero, ...p.gallery.map((g) => g.photo), ...p.sections.map((s) => s.photo)])
  if (f && !existsSync(join(dir, "photos", f))) fail(`photo not found: photos/${f}`);

rmSync("public/photos", { recursive: true, force: true });
if (existsSync(join(dir, "photos"))) cpSync(join(dir, "photos"), "public/photos", { recursive: true });
// Colors a host may change, as [theme] in property.toml.
const theme = Object.entries(raw.theme ?? {});
for (const [k, v] of theme) if (!["pine", "lake", "sun", "paper", "wash", "ink"].includes(k) || !/^#[0-9a-f]{6}$/i.test(v)) fail(`[theme] ${k}: use a color such as "#24483c"`);
writeFileSync("public/theme.css", `:root{${theme.map(([k, v]) => `--${k}:${v}`).join(";")}}\n`);
mkdirSync("src/generated", { recursive: true });
writeFileSync("src/generated/property.ts",
  `// Built by scripts/build-property.mjs. Don't edit.\nimport type { Property } from "../property";\nexport default ${JSON.stringify(p, null, 1)} as Property;\n`);
console.log(`Property: ${p.name} (${dir})`);
