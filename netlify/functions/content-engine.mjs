// ApertureCodex — Content Engine preview generator
// POST { email, name, company, website, size, c1, c2, c3, icp }
// Returns { pillars: [...], competitor_note }.
//
// Lead capture for the Content Engine now happens through the Webflow
// form_submission webhook (/api/webflow-webhook), so this function no longer
// creates Close leads. When generation succeeds, the FULL internal 90-day plan
// is saved by email and attached to the Close lead as a note, either now (if the
// lead already exists) or later when the webhook creates/finds the lead.
// The browser response still contains only the preview pillars.
import { corsHeaders, checkOrigin, json } from "./lib/cors.mjs";
import { clientIp, isRateLimited } from "./lib/ratelimit.mjs";
import { cleanText, honeypotTripped } from "./lib/capture.mjs";
import { calendarPromptSection, calendarJsonShape, saveAndAttachPlan } from "./lib/calendar.mjs";

// AI Gateway currently serves this Sonnet id directly (docs.netlify.com/build/ai-gateway/overview).
export const DEFAULT_MODEL = "claude-sonnet-5-5";

function cleanKey(v) {
  return String(v || "").trim().replace(/^["']|["']$/g, "");
}

function trimSlash(u) {
  return String(u || "").replace(/\/+$/, "");
}

// Default path is Netlify AI Gateway: ANTHROPIC_API_KEY + ANTHROPIC_BASE_URL.
// Content_engine_Key_3 is used only when CONTENT_ENGINE_USE_OWN_KEY=true.
export function resolveAnthropicConfig(env = process.env) {
  const model = cleanKey(env.MODEL) || DEFAULT_MODEL;
  const timeoutMs = Number(env.CONTENT_ENGINE_TIMEOUT_MS || 45000);
  const maxTokens = Number(env.CONTENT_ENGINE_MAX_TOKENS || 8000);
  const useOwnKey = String(env.CONTENT_ENGINE_USE_OWN_KEY || "").toLowerCase() === "true";

  if (useOwnKey) {
    const apiKey = cleanKey(env.Content_engine_Key_3);
    if (!apiKey) {
      return { ok: false, error: "CONTENT_ENGINE_USE_OWN_KEY is true but Content_engine_Key_3 is missing" };
    }
    return { ok: true, mode: "own_key", apiKey, baseUrl: "https://api.anthropic.com", model, timeoutMs, maxTokens };
  }

  const apiKey = cleanKey(env.ANTHROPIC_API_KEY);
  const injectedBase = trimSlash(env.ANTHROPIC_BASE_URL);
  if (!apiKey) {
    return {
      ok: false,
      error: "AI Gateway credentials missing: ANTHROPIC_API_KEY is not set. Netlify injects ANTHROPIC_API_KEY and ANTHROPIC_BASE_URL when the project has no Anthropic key of its own.",
    };
  }
  if (!injectedBase) {
    console.log("GEN_WARN ANTHROPIC_BASE_URL missing; falling back to https://api.anthropic.com");
  }
  return {
    ok: true,
    mode: "gateway",
    apiKey,
    baseUrl: injectedBase || "https://api.anthropic.com",
    model,
    timeoutMs,
    maxTokens,
  };
}

function normalizeUrl(u) {
  if (!u) return null;
  u = String(u).trim();
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  try {
    const url = new URL(u);
    return /^https?:$/.test(url.protocol) ? url.toString() : null;
  } catch { return null; }
}

// Block obvious internal targets (the function fetches visitor-supplied URLs).
function isPublicHttpUrl(u) {
  try {
    const url = new URL(u);
    const h = url.hostname.toLowerCase();
    if (!/^https?:$/.test(url.protocol)) return false;
    if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return false;
    if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1)/.test(h)) return false;
    return true;
  } catch { return false; }
}

async function fetchText(url, cap = 6000, timeoutMs = 5000) {
  const u = normalizeUrl(url);
  if (!u || !isPublicHttpUrl(u)) return "";
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(u, {
      signal: ctrl.signal,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; ApertureCodexBot/1.0)" },
      redirect: "follow",
    });
    if (!res.ok) return "";
    const html = await res.text();
    return html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&[a-z#0-9]+;/gi, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, cap);
  } catch {
    return "";
  } finally {
    clearTimeout(t);
  }
}

export async function callClaude(payload, siteText, compTexts, { env = process.env, fetchImpl = fetch } = {}) {
  const compBlock = compTexts
    .map((c, i) => (c.text ? `COMPETITOR ${i + 1} (${c.name}):\n${c.text}` : `COMPETITOR ${i + 1} (${c.name}): (site not readable — use the name only)`))
    .join("\n\n");

  const prompt = `You are the research engine for ApertureCodex, a revenue consultancy. Build a PREVIEW of a "90-Day Content Engine" for a prospect.

METHODOLOGY (follow strictly):
- Prioritize the diagnostic language this prospect's exact buyer types into Google when the problem hurts — NOT high-volume category head terms.
- Prefer low-competition, high-intent wedge terms (size/stage wedges, comparison searches, "why is X happening" searches) over anything their competitors already dominate.
- Mine the competitor pages for the words the market uses, then find the gaps they are NOT covering.
- Every pillar must map to a plausible CTA that moves a reader toward revenue.
- Titles must be honest and specific. No clickbait, no hype words.

PROSPECT:
Company: ${payload.company}
Website text: ${siteText || "(site not readable)"}
Ideal customer (their words): ${payload.icp || "(not provided)"}
Company size: ${payload.size || "(not provided)"}

${compBlock}

${calendarPromptSection()}
Return ONLY valid JSON, no markdown fences, in exactly this shape:
{
  "pillars": [
    {
      "name": "short pillar name",
      "wedge_type": "Diagnostic wedge | Size & stage wedge | Comparison wedge | Category gap",
      "why_it_converts": "one sentence, specific to this prospect's buyer",
      "sample_titles": ["title 1", "title 2"],
      "cta": "what each piece asks the reader to do next, one short phrase"
    }
  ],
  "competitor_note": "one sentence naming which competitor gaps these pillars exploit, mentioning at least one competitor by name"
}
Exactly 3 pillars in "pillars" (the preview). Write for the stated ideal customer.${calendarJsonShape()}`;

  const cfg = resolveAnthropicConfig(env);
  if (!cfg.ok) {
    console.log("GEN_ERR", cfg.error);
    throw new Error(cfg.error);
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs);
  let res;
  try {
    res = await fetchImpl(cfg.baseUrl + "/v1/messages", {
      method: "POST",
      signal: ctrl.signal,
      headers: { "x-api-key": cfg.apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: cfg.model, max_tokens: cfg.maxTokens, messages: [{ role: "user", content: prompt }] }),
    });
  } catch (e) {
    if (e?.name === "AbortError") throw new Error("anthropic timeout after " + cfg.timeoutMs + "ms");
    throw e;
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error("anthropic HTTP " + res.status);
  const data = await res.json();
  let text = (data.content?.[0]?.text || "").trim();
  text = text.replace(/^```json?\s*/i, "").replace(/```\s*$/, "");
  return JSON.parse(text);
}

export default async function handler(req) {
  const origin = req.headers.get("origin") || "";
  const headers = corsHeaders(origin);
  // 204 responses must have a NULL body — an empty string throws and 502s the preflight.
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

  const comps = [payload.c1, payload.c2, payload.c3].map((c) => cleanText(c, 200)).filter(Boolean).slice(0, 3);
  const [siteText, ...compTextsRaw] = await Promise.all([
    fetchText(payload.website, 6000),
    ...comps.map((c) => fetchText(c, 4000)),
  ]);
  const compTexts = comps.map((name, i) => ({ name, text: compTextsRaw[i] || "" }));

  try {
    const result = await callClaude(payload, siteText, compTexts);
    await saveAndAttachPlan(payload, result);
    // Never send the internal full plan to the browser.
    const { full_plan, ...preview } = result || {};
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
