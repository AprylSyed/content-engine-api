// Internal auth for the Content Engine background plan job.
// Prefer CONTENT_ENGINE_PLAN_SECRET; otherwise derive from the already-configured Close key.

import crypto from "node:crypto";

const MAX_AGE_MS = 5 * 60 * 1000;

export function planTriggerSecret(env = process.env) {
  return String(env.CONTENT_ENGINE_PLAN_SECRET || env.CLOSE || env.CLOSE_API_KEY || "").trim();
}

export function signPlanTrigger(secret, rawBody, timestamp) {
  return crypto.createHmac("sha256", secret).update(String(timestamp) + "." + rawBody).digest("hex");
}

export function verifyPlanTrigger({ rawBody, signature, timestamp, secret, now = Date.now() }) {
  if (!secret || !signature || !timestamp) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > MAX_AGE_MS) return false;
  const expected = signPlanTrigger(secret, rawBody, timestamp);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(String(signature).trim().toLowerCase(), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function backgroundPlanUrl(req) {
  const origin = new URL(req.url).origin;
  return origin + "/.netlify/functions/content-engine-plan-background";
}
