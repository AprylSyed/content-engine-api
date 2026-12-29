// ApertureCodex — Content Engine preview generator
// POST { email, name, company, website, size, c1, c2, c3, icp }
// Returns { pillars: [...], competitor_note } quickly.
//
// The full 90-day plan is generated asynchronously by
// content-engine-plan-background so this request stays inside the sync timeout.
import { corsHeaders, checkOrigin, json } from "./lib/cors.mjs";
import { clientIp, isRateLimited } from "./lib/ratelimit.mjs";
import { cleanText, honeypotTripped } from "./lib/capture.mjs";
import { generatePreview, scrapeProspect, resolveAnthropicConfig, PREVIEW_MODEL, PLAN_MODEL } from "./lib/generate.mjs";
import { backgroundPlanUrl, planTriggerSecret, signPlanTrigger } from "./lib/plan-auth.mjs";

export { resolveAnthropicConfig, PREVIEW_MODEL, PLAN_MODEL };
export const DEFAULT_MODEL = PLAN_MODEL;

export async function triggerPlanJob(req, job, { env = process.env, fetchImpl = fetch } = {}) {
  const secret = planTriggerSecret(env);
  if (!secret) {
    console.log("CE_PLAN_WARN trigger_secret_missing");
    return false;
  }
  const rawBody = JSON.stringify(job);
  const timestamp = String(Date.now());
  const signature = signPlanTrigger(secret, rawBody, timestamp);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try {
    const res = await fetchImpl(backgroundPlanUrl(req), {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "content-type": "application/json",
        "x-content-engine-timestamp": timestamp,
        "x-content-engine-signature": signature,
      },
      body: rawBody,
    });
    if (!res.ok && res.status !== 202) {
      console.log("CE_PLAN_WARN trigger_failed", res.status);
      return false;
    }
    return true;
  } catch (e) {
    console.log("CE_PLAN_WARN trigger_error", String(e?.message || e).slice(0, 80));
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export default async function handler(req) {
  const origin = req.headers.get("origin") || "";
  const headers = corsHeaders(origin);
  if (req.method === "OPTIONS") {
    return new Response(null, { status: origin && !headers["Access-Control-Allow-Origin"] ? 403 : 204, headers });
  }
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, headers);

  const oc = checkOrigin(req);
  if (!oc.ok) return json({ error: "forbidden" }, 403, headers);

  if (await isRateLimited("ce:" + clientIp(req), { limit: Number(process.env.CONTENT_ENGINE_RATE_LIMIT_PER_HOUR || 10) })) {
    return json({ error: "rate_limited" }, 429, { ...headers, "Retry-After": "3600" });
  }

  let payload;
  try { payload = await req.json(); } catch { payload = null; }
  if (!payload || typeof payload !== "object" || !cleanText(payload.company, 200)) {
    return json({ error: "missing_fields" }, 400, headers);
  }
  if (honeypotTripped(payload)) return json({ error: "generation_failed" }, 400, headers);
  payload.company = cleanText(payload.company, 200);
  payload.icp = cleanText(payload.icp, 500);
  payload.size = cleanText(payload.size, 100);
  payload.c1 = cleanText(payload.c1, 200);
  payload.c2 = cleanText(payload.c2, 200);
  payload.c3 = cleanText(payload.c3, 200);

  try {
    const { siteText, compTexts } = await scrapeProspect(payload);
    const preview = await generatePreview(payload, siteText, compTexts);
    if (payload.email) {
      await triggerPlanJob(req, { payload, siteText, compTexts, preview });
    }
    return json(preview, 200, headers);
  } catch (e) {
    console.log("GEN_ERR", String(e?.message || e).slice(0, 240));
    return json({ error: "generation_failed" }, 502, headers);
  }
}

export const config = {
  path: "/api/content-engine",
  rateLimit: {
    windowLimit: 15,
    windowSize: 60,
    aggregateBy: ["ip", "domain"],
  },
};
