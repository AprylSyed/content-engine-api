// Background Content Engine plan generator.
// Invoked only by /api/content-engine with a signed internal request.
// Generates the full 90-day plan, stores it in Blobs by email, and attaches it
// to the Close lead when that lead already exists or is created later.

import { generateFullPlan, scrapeProspect } from "./lib/generate.mjs";
import { saveAndAttachPlan } from "./lib/calendar.mjs";
import { planTriggerSecret, verifyPlanTrigger } from "./lib/plan-auth.mjs";

function reply(body, status) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export default async function handler(req) {
  if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405);

  const rawBody = await req.text();
  const secret = planTriggerSecret();
  const ok = verifyPlanTrigger({
    rawBody,
    signature: req.headers.get("x-content-engine-signature"),
    timestamp: req.headers.get("x-content-engine-timestamp"),
    secret,
  });
  if (!ok) {
    console.log("CE_PLAN_ERR unauthorized_background_trigger");
    return reply({ error: "unauthorized" }, 401);
  }

  let job;
  try { job = JSON.parse(rawBody); } catch { return reply({ error: "invalid_json" }, 400); }
  const payload = job?.payload && typeof job.payload === "object" ? job.payload : null;
  if (!payload?.company) return reply({ error: "missing_fields" }, 400);

  try {
    let siteText = job.siteText || "";
    let compTexts = Array.isArray(job.compTexts) ? job.compTexts : [];
    if (!siteText && !compTexts.length) {
      const scraped = await scrapeProspect(payload);
      siteText = scraped.siteText;
      compTexts = scraped.compTexts;
    }
    const result = await generateFullPlan(payload, siteText, compTexts, job.preview || {});
    if (job.preview?.pillars && !result.pillars) result.pillars = job.preview.pillars;
    if (job.preview?.competitor_note && !result.competitor_note) result.competitor_note = job.preview.competitor_note;
    const saved = await saveAndAttachPlan(payload, result);
    console.log("CE_PLAN_OK", saved.saved ? "saved" : "not_saved", saved.attached ? "attached" : "pending");
    return reply({ ok: true, ...saved }, 200);
  } catch (e) {
    console.log("CE_PLAN_ERR", String(e?.message || e).slice(0, 240));
    return reply({ error: "plan_failed" }, 500);
  }
}

export const config = {
  background: true,
};
