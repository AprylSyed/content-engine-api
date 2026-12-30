// Shared Content Engine generation helpers.
// Preview stays small and synchronous; the full 90-day plan runs in the background function.

import { calendarPromptSection } from "./calendar.mjs";

export const PREVIEW_MODEL = "claude-haiku-4-5";
export const PLAN_MODEL = "claude-sonnet-5-5";

function cleanKey(v) {
  return String(v || "").trim().replace(/^["']|["']$/g, "");
}

function trimSlash(u) {
  return String(u || "").replace(/\/+$/, "");
}

export function resolveAnthropicConfig(env = process.env, purpose = "preview") {
  const isPlan = purpose === "plan";
  const model = cleanKey(isPlan ? (env.MODEL || env.CONTENT_ENGINE_PLAN_MODEL) : env.CONTENT_ENGINE_PREVIEW_MODEL)
    || (isPlan ? PLAN_MODEL : PREVIEW_MODEL);
  const timeoutMs = Number(isPlan
    ? (env.CONTENT_ENGINE_PLAN_TIMEOUT_MS || 120000)
    : (env.CONTENT_ENGINE_TIMEOUT_MS || 12000));
  const maxTokens = Number(isPlan
    ? (env.CONTENT_ENGINE_MAX_TOKENS || 16000)
    : (env.CONTENT_ENGINE_PREVIEW_MAX_TOKENS || 1200));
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

export function normalizeUrl(u) {
  if (!u) return null;
  u = String(u).trim();
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  try {
    const url = new URL(u);
    return /^https?:$/.test(url.protocol) ? url.toString() : null;
  } catch { return null; }
}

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

export async function fetchText(url, cap = 6000, timeoutMs = 3500) {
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

export async function scrapeProspect(payload) {
  const comps = [payload.c1, payload.c2, payload.c3].map((c) => String(c || "").trim()).filter(Boolean).slice(0, 3);
  const [siteText, ...compTextsRaw] = await Promise.all([
    fetchText(payload.website, 4000, 3500),
    ...comps.map((c) => fetchText(c, 2500, 3500)),
  ]);
  return {
    siteText,
    compTexts: comps.map((name, i) => ({ name, text: compTextsRaw[i] || "" })),
  };
}

function prospectBlock(payload, siteText, compTexts) {
  const compBlock = (compTexts || [])
    .map((c, i) => (c.text ? `COMPETITOR ${i + 1} (${c.name}):\n${c.text}` : `COMPETITOR ${i + 1} (${c.name}): (site not readable — use the name only)`))
    .join("\n\n");
  return `PROSPECT:
Company: ${payload.company}
Website text: ${siteText || "(site not readable)"}
Ideal customer (their words): ${payload.icp || "(not provided)"}
Company size: ${payload.size || "(not provided)"}

${compBlock}`;
}

export function previewPrompt(payload, siteText, compTexts) {
  return `You are the research engine for ApertureCodex, a revenue consultancy. Build a PREVIEW of a "90-Day Content Engine" for a prospect.

METHODOLOGY (follow strictly):
- Prioritize the diagnostic language this prospect's exact buyer types into Google when the problem hurts — NOT high-volume category head terms.
- Prefer low-competition, high-intent wedge terms (size/stage wedges, comparison searches, "why is X happening" searches) over anything their competitors already dominate.
- Mine the competitor pages for the words the market uses, then find the gaps they are NOT covering.
- Every pillar must map to a plausible CTA that moves a reader toward revenue.
- Titles must be honest and specific. No clickbait, no hype words.

${prospectBlock(payload, siteText, compTexts)}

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
Exactly 3 pillars. Write for the stated ideal customer. Do not include a full_plan.`;
}

export function fullPlanPrompt(payload, siteText, compTexts, preview = {}) {
  const previewPillars = Array.isArray(preview?.pillars) ? preview.pillars : [];
  return `You are the research engine for ApertureCodex, a revenue consultancy. Build the FULL internal 90-day Content Engine plan for a prospect.

${prospectBlock(payload, siteText, compTexts)}

Preview pillars already shown to the prospect:
${JSON.stringify(previewPillars)}
Competitor note: ${preview?.competitor_note || ""}

${calendarPromptSection()}
Return ONLY valid JSON, no markdown fences, in exactly this shape:
{
  "pillars": ${JSON.stringify(previewPillars.length ? previewPillars : [])},
  "competitor_note": ${JSON.stringify(preview?.competitor_note || "")},
  "full_plan": {
    "pillars": [{ "name": "", "wedge_type": "", "why_it_converts": "", "cta": "" }],
    "calendar": [{ "week": 1, "pillar": "", "blog_title": "", "target_keyword": "", "funnel_stage": "Awareness | Consideration | Decision", "cta": "", "linkedin_posts": ["", "", ""] }],
    "cta_architecture": "",
    "keyword_ideas": [{ "keyword": "", "intent": "", "pillar": "", "note": "" }]
  }
}
Keep the preview pillars unchanged. "calendar" must have exactly 12 weeks.`;
}

async function callAnthropic(prompt, purpose, { env = process.env, fetchImpl = fetch } = {}) {
  const cfg = resolveAnthropicConfig(env, purpose);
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
  const text = extractAnthropicText(data);
  if (data.stop_reason === "max_tokens") {
    console.log("GEN_ERR anthropic stop_reason max_tokens", "purpose", purpose, "chars", text.length);
    throw new Error("anthropic response truncated at max_tokens");
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    console.log("GEN_ERR anthropic json", String(e?.message || e).slice(0, 80), "purpose", purpose, "stop", data.stop_reason || "", "chars", text.length);
    throw e;
  }
}

// Sonnet 5.5 thinks by default, so the first content block can be thinking
// and content[0].text is empty. Join every text block instead.
export function extractAnthropicText(data) {
  const blocks = Array.isArray(data?.content) ? data.content : [];
  let text = blocks
    .filter((b) => b && (b.type === "text" || (b.type == null && typeof b.text === "string")))
    .map((b) => String(b.text || ""))
    .join("\n")
    .trim();
  if (!text) {
    const types = blocks.map((b) => b?.type || "unknown").join(",") || "none";
    console.log("GEN_ERR anthropic no_text_block", "stop", data?.stop_reason || "", "blocks", types);
    throw new Error("anthropic returned no text block");
  }
  text = text.replace(/^```json?\s*/i, "").replace(/```\s*$/, "").trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start > 0 && end > start) text = text.slice(start, end + 1);
  return text;
}

export async function generatePreview(payload, siteText, compTexts, opts = {}) {
  const result = await callAnthropic(previewPrompt(payload, siteText, compTexts), "preview", opts);
  const { full_plan, ...preview } = result || {};
  return preview;
}

export async function generateFullPlan(payload, siteText, compTexts, preview, opts = {}) {
  return callAnthropic(fullPlanPrompt(payload, siteText, compTexts, preview), "plan", opts);
}
