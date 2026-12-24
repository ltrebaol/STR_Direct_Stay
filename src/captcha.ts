/** Cloudflare Turnstile: tells people from bots on the public forms. Off until both keys are set. */
import { Problem, type Env } from "./util";

const URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const captchaOn = (env: Env) => Boolean(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY);
/** Cloudflare's public test keys let everyone through. */
export const captchaTesting = (env: Env) => /^[123]x0{10}/.test(env.TURNSTILE_SECRET_KEY ?? "");

export async function checkHuman(env: Env, token: string | undefined, ip: string): Promise<void> {
  if (!captchaOn(env)) return;
  if (!token || token.length > 2048) throw new Problem("Please wait for the check that you're a person, then send the form again.");
  let ok = false;
  try {
    const r = await fetch(URL, { method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ secret: env.TURNSTILE_SECRET_KEY, response: token, remoteip: ip }) });
    ok = ((await r.json()) as { success?: boolean }).success === true;
  } catch (e) { console.error("Turnstile didn't answer", (e as Error).name); }
  if (!ok) throw new Problem("We couldn't check that you're a person. Please try again, or email us instead.");
}
