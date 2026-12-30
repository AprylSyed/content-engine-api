// Content Engine plan: builds the FULL internal 90-day plan (pillars, 12-week
// calendar, LinkedIn topics, CTA architecture, keyword ideas) and attaches it to
// the Close lead as note(s), whichever comes first: generation or lead creation.

import { findLeadByEmail, normalizeEmail, cleanText } from "./capture.mjs";
import { savePlan, loadPlan, markAttached } from "./plan-store.mjs";

export const NOTE_CHUNK = 12000; // Close notes hold far more; stay well under any limit.

export function calendarPromptSection() {
  return [
    "",
    "Also build the FULL internal 90-day plan that Apryl walks through on the call and sends afterwards. It is never shown on the preview page.",
    "Include, in \"full_plan\":",
    "- 4 to 6 content pillars (the 3 preview pillars plus the others), each with wedge_type, why_it_converts and a CTA.",
    "- A 12-week calendar: one pillar blog per week, with the working title, target keyword, pillar, funnel stage, CTA, and 3 LinkedIn post topics that the blog feeds.",
    "- The CTA architecture: how a reader moves from first click to booked meeting.",
    "- Keyword ideas behind the recommendations, with estimated intent. Mark volume/difficulty as estimates unless present in the supplied text; never invent precise numbers as facts.",
    "",
  ].join("\n");
}

export function calendarJsonShape() {
  return [
    ",",
    "  \"full_plan\": {",
    "    \"pillars\": [{ \"name\": \"\", \"wedge_type\": \"\", \"why_it_converts\": \"\", \"cta\": \"\" }],",
    "    \"calendar\": [{ \"week\": 1, \"pillar\": \"\", \"blog_title\": \"\", \"target_keyword\": \"\", \"funnel_stage\": \"Awareness | Consideration | Decision\", \"cta\": \"\", \"linkedin_posts\": [\"\", \"\", \"\"] }],",
    "    \"cta_architecture\": \"\",",
    "    \"keyword_ideas\": [{ \"keyword\": \"\", \"intent\": \"\", \"pillar\": \"\", \"note\": \"\" }]",
    "  }",
    "}",
    "\"calendar\" must have exactly 12 weeks.",
  ].join("\n");
}

const t = (v, n = 400) => cleanText(v, n);

export function formatPlanMarkdown(result, payload = {}, generatedAt = new Date().toISOString()) {
  const L = [];
  L.push("# Content Engine — full 90-day plan (internal)");
  L.push("Company: " + (t(payload.company, 200) || "-"));
  if (payload.website) L.push("Website: " + t(payload.website, 300));
  if (payload.icp) L.push("Ideal customer: " + t(payload.icp, 500));
  const size = payload.size || payload["company-size"];
  if (size) L.push("Company size: " + t(size, 100));
  const comps = [payload.c1, payload.c2, payload.c3].filter(Boolean);
  if (comps.length) L.push("Competitors: " + comps.map((c) => t(c, 200)).join(", "));
  L.push("Generated: " + generatedAt);
  L.push("");

  const fp = result?.full_plan && typeof result.full_plan === "object" ? result.full_plan : null;
  const pillars = Array.isArray(fp?.pillars) && fp.pillars.length ? fp.pillars : (result?.pillars || []);
  L.push("## Pillars (" + pillars.length + ")");
  pillars.forEach((p, i) => {
    L.push((i + 1) + ". " + t(p?.name, 200) + (p?.wedge_type ? " [" + t(p.wedge_type, 80) + "]" : ""));
    if (p?.why_it_converts) L.push("   Why it converts: " + t(p.why_it_converts, 600));
    if (p?.cta) L.push("   CTA: " + t(p.cta, 300));
    if (Array.isArray(p?.sample_titles) && p.sample_titles.length) L.push("   Sample titles: " + p.sample_titles.map((x) => t(x, 200)).join(" / "));
  });
  if (result?.competitor_note) L.push("", "Competitor note: " + t(result.competitor_note, 600));

  if (fp && Array.isArray(fp.calendar) && fp.calendar.length) {
    L.push("", "## 12-week calendar");
    fp.calendar.forEach((w, i) => {
      L.push("");
      L.push("### Week " + (w?.week ?? i + 1) + (w?.pillar ? " — " + t(w.pillar, 200) : ""));
      if (w?.blog_title) L.push("- Blog: " + t(w.blog_title, 300));
      if (w?.target_keyword) L.push("- Target keyword: " + t(w.target_keyword, 200));
      if (w?.funnel_stage) L.push("- Funnel stage: " + t(w.funnel_stage, 60));
      if (w?.cta) L.push("- CTA: " + t(w.cta, 300));
      const li = Array.isArray(w?.linkedin_posts) ? w.linkedin_posts : [];
      if (li.length) {
        L.push("- LinkedIn posts:");
        li.forEach((x) => L.push("  - " + t(x, 300)));
      }
    });
  } else {
    L.push("", "(The full 12-week calendar was not returned by the generator; preview pillars above only.)");
  }
  if (fp?.cta_architecture) L.push("", "## CTA architecture", t(fp.cta_architecture, 3000));
  if (fp && Array.isArray(fp.keyword_ideas) && fp.keyword_ideas.length) {
    L.push("", "## Keyword ideas");
    fp.keyword_ideas.forEach((k) => {
      const parts = [t(k?.keyword, 200)];
      if (k?.intent) parts.push("intent: " + t(k.intent, 80));
      if (k?.pillar) parts.push("pillar: " + t(k.pillar, 120));
      if (k?.note) parts.push(t(k.note, 300));
      L.push("- " + parts.filter(Boolean).join(" | "));
    });
  }
  return L.join("\n");
}

export function splitNote(text, size = NOTE_CHUNK) {
  const s = String(text || "");
  if (s.length <= size) return [s];
  const chunks = [];
  let cur = "";
  for (const line of s.split("\n")) {
    if (cur && cur.length + line.length + 1 > size) { chunks.push(cur); cur = ""; }
    if (line.length > size) {
      for (let i = 0; i < line.length; i += size) chunks.push(line.slice(i, i + size));
      continue;
    }
    cur = cur ? cur + "\n" + line : line;
  }
  if (cur) chunks.push(cur);
  return chunks;
}

export function closeClient(key, fetchImpl = fetch) {
  const auth = "Basic " + Buffer.from(key + ":").toString("base64");
  return async (method, path, body) => {
    const res = await fetchImpl("https://api.close.com/api/v1" + path, {
      method,
      headers: { Authorization: auth, "Content-Type": "application/json", Accept: "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    return { ok: res.ok, status: res.status, data };
  };
}

export async function writePlanNotes(close, leadId, markdown) {
  const parts = splitNote(markdown);
  let okAll = true;
  for (let i = 0; i < parts.length; i++) {
    const head = parts.length > 1 ? "(part " + (i + 1) + " of " + parts.length + ")\n" : "";
    const r = await close("POST", "/activity/note/", { lead_id: leadId, note: head + parts[i] });
    if (!r.ok) okAll = false;
  }
  return okAll;
}

async function fillSourceIfEmpty(close, lead, env) {
  const fid = env.CLOSE_FIELD_LEAD_SOURCE_DETAIL || "";
  if (!fid || !lead) return;
  const cur = lead.custom && lead.custom[fid] !== undefined ? lead.custom[fid] : lead["custom." + fid];
  if (cur === undefined || cur === null || cur === "") {
    await close("PUT", "/lead/" + lead.id + "/", { ["custom." + fid]: "Content Engine" });
  }
}

// Called after generation. Saves the plan by email, then attaches it if the lead already exists.
// Never creates a lead and never throws.
export async function saveAndAttachPlan(payload, result, { env = process.env, fetchImpl = fetch, now = Date.now() } = {}) {
  try {
    const email = normalizeEmail(payload?.email);
    const markdown = formatPlanMarkdown(result, payload, new Date(now).toISOString());
    if (!email) {
      console.log("CE_PLAN_WARN no_valid_email_plan_not_saved");
      return { saved: false, attached: false };
    }
    await savePlan(email, { email, generated_at: new Date(now).toISOString(), markdown });
    const key = env.CLOSE || env.CLOSE_API_KEY;
    if (!key) return { saved: true, attached: false };
    const close = closeClient(key, fetchImpl);
    let lead = await findLeadByEmail(close, email);
    if (!lead) {
      // The webhook may be creating the lead right now; check once more shortly.
      await new Promise((r) => setTimeout(r, Number(env.CE_PLAN_RECHECK_MS ?? 3000)));
      lead = await findLeadByEmail(close, email);
      const stored = await loadPlan(email);
      if (!lead || stored?.attached_lead_id) return { saved: true, attached: Boolean(stored?.attached_lead_id) };
    }
    const ok = await writePlanNotes(close, lead.id, markdown);
    if (ok) {
      await markAttached(email, lead.id, now);
      await fillSourceIfEmpty(close, lead, env);
    }
    return { saved: true, attached: ok };
  } catch (e) {
    console.log("CE_PLAN_ERR", String(e?.message || e).slice(0, 80));
    return { saved: false, attached: false };
  }
}

// Called after a Content Engine lead is created or found (webhook or lead-capture).
// Attaches a saved plan that is not yet attached to this lead. Never throws.
export async function attachPendingPlan(email, leadId, { env = process.env, fetchImpl = fetch, now = Date.now() } = {}) {
  try {
    const e = normalizeEmail(email);
    if (!e || !leadId) return false;
    const plan = await loadPlan(e);
    if (!plan?.markdown) return false;
    if (plan.attached_lead_id === leadId) return false;
    const key = env.CLOSE || env.CLOSE_API_KEY;
    if (!key) return false;
    const close = closeClient(key, fetchImpl);
    const ok = await writePlanNotes(close, leadId, plan.markdown);
    if (ok) await markAttached(e, leadId, now);
    return ok;
  } catch (err) {
    console.log("CE_PLAN_ERR attach_pending", String(err?.message || err).slice(0, 80));
    return false;
  }
}
