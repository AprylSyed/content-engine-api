import { test } from "node:test";
import assert from "node:assert/strict";

import contentEngine, { triggerPlanJob } from "../netlify/functions/content-engine.mjs";
import planBackground from "../netlify/functions/content-engine-plan-background.mjs";
import { PREVIEW_MODEL, PLAN_MODEL, resolveAnthropicConfig, generatePreview, previewPrompt } from "../netlify/functions/lib/generate.mjs";
import { planTriggerSecret, signPlanTrigger, verifyPlanTrigger } from "../netlify/functions/lib/plan-auth.mjs";

test("preview uses a fast Gateway model and the full plan uses Sonnet", () => {
  assert.equal(PREVIEW_MODEL, "claude-haiku-4-5");
  assert.equal(PLAN_MODEL, "claude-sonnet-5-5");
  assert.equal(resolveAnthropicConfig({ ANTHROPIC_API_KEY: "gw" }, "preview").model, "claude-haiku-4-5");
  assert.equal(resolveAnthropicConfig({ ANTHROPIC_API_KEY: "gw" }, "plan").model, "claude-sonnet-5-5");
  assert.ok(resolveAnthropicConfig({ ANTHROPIC_API_KEY: "gw" }, "preview").maxTokens <= 1200);
  assert.ok(resolveAnthropicConfig({ ANTHROPIC_API_KEY: "gw" }, "preview").timeoutMs <= 12000);
});

test("gateway is the default and ignores Content_engine_Key_3", () => {
  const cfg = resolveAnthropicConfig({
    ANTHROPIC_API_KEY: "gateway-key",
    ANTHROPIC_BASE_URL: "https://gateway.example/anthropic/",
    Content_engine_Key_3: "invalid-own-key",
  }, "plan");
  assert.equal(cfg.ok, true);
  assert.equal(cfg.mode, "gateway");
  assert.equal(cfg.apiKey, "gateway-key");
  assert.equal(cfg.baseUrl, "https://gateway.example/anthropic");
});

test("own key is used only when CONTENT_ENGINE_USE_OWN_KEY=true", () => {
  const cfg = resolveAnthropicConfig({
    CONTENT_ENGINE_USE_OWN_KEY: "true",
    Content_engine_Key_3: "own-key",
    ANTHROPIC_API_KEY: "gateway-key",
    ANTHROPIC_BASE_URL: "https://gateway.example/anthropic",
  }, "preview");
  assert.equal(cfg.ok, true);
  assert.equal(cfg.mode, "own_key");
  assert.equal(cfg.apiKey, "own-key");
  assert.equal(cfg.baseUrl, "https://api.anthropic.com");
});

test("missing gateway key is a clear config error", () => {
  const cfg = resolveAnthropicConfig({ Content_engine_Key_3: "invalid-own-key" }, "preview");
  assert.equal(cfg.ok, false);
  assert.match(cfg.error, /ANTHROPIC_API_KEY is not set/);
});

test("preview prompt does not request the full 90-day plan", () => {
  const prompt = previewPrompt({ company: "Acme" }, "", []);
  assert.match(prompt, /Exactly 3 pillars/);
  assert.equal(/full_plan/.test(prompt) && !/Do not include a full_plan/.test(prompt), false);
  assert.match(prompt, /Do not include a full_plan/);
});

test("generatePreview posts a small Haiku request to the gateway", async () => {
  let seen = null;
  const fetchImpl = async (url, opts) => {
    seen = { url, headers: opts.headers, body: JSON.parse(opts.body) };
    return new Response(JSON.stringify({
      content: [{ text: JSON.stringify({ pillars: [{ name: "P1" }], competitor_note: "ok", full_plan: { calendar: [] } }) }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const result = await generatePreview(
    { company: "Acme" },
    "",
    [],
    {
      env: {
        ANTHROPIC_API_KEY: "gateway-key",
        ANTHROPIC_BASE_URL: "https://gateway.example/anthropic",
        Content_engine_Key_3: "invalid-own-key",
      },
      fetchImpl,
    },
  );
  assert.equal(result.competitor_note, "ok");
  assert.equal(result.full_plan, undefined);
  assert.equal(seen.url, "https://gateway.example/anthropic/v1/messages");
  assert.equal(seen.headers["x-api-key"], "gateway-key");
  assert.equal(seen.body.model, "claude-haiku-4-5");
  assert.ok(seen.body.max_tokens <= 1200);
  assert.match(seen.body.messages[0].content, /Do not include a full_plan/);
});

test("background trigger signature is required and verified", () => {
  const secret = "plan-secret";
  const body = JSON.stringify({ payload: { company: "Acme" } });
  const ts = String(Date.now());
  const sig = signPlanTrigger(secret, body, ts);
  assert.equal(verifyPlanTrigger({ rawBody: body, signature: sig, timestamp: ts, secret }), true);
  assert.equal(verifyPlanTrigger({ rawBody: body, signature: sig, timestamp: ts, secret: "other" }), false);
  assert.equal(verifyPlanTrigger({ rawBody: body + " ", signature: sig, timestamp: ts, secret }), false);
  assert.equal(planTriggerSecret({ CLOSE_API_KEY: "close-key" }), "close-key");
});

test("background function rejects unauthenticated calls", async () => {
  const prev = process.env.CONTENT_ENGINE_PLAN_SECRET;
  process.env.CONTENT_ENGINE_PLAN_SECRET = "plan-secret";
  try {
    const res = await planBackground(new Request("https://x/.netlify/functions/content-engine-plan-background", {
      method: "POST",
      body: JSON.stringify({ payload: { company: "Acme" } }),
    }));
    assert.equal(res.status, 401);
  } finally {
    if (prev === undefined) delete process.env.CONTENT_ENGINE_PLAN_SECRET;
    else process.env.CONTENT_ENGINE_PLAN_SECRET = prev;
  }
});

test("sync handler returns preview pillars and triggers the background job with a signature", async () => {
  const prev = {
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
    CONTENT_ENGINE_PLAN_SECRET: process.env.CONTENT_ENGINE_PLAN_SECRET,
    CONTENT_ENGINE_USE_OWN_KEY: process.env.CONTENT_ENGINE_USE_OWN_KEY,
  };
  process.env.ANTHROPIC_API_KEY = "gateway-key";
  process.env.ANTHROPIC_BASE_URL = "https://gateway.example/anthropic";
  process.env.CONTENT_ENGINE_PLAN_SECRET = "plan-secret";
  delete process.env.CONTENT_ENGINE_USE_OWN_KEY;

  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), headers: opts.headers || {}, body: opts.body });
    if (String(url).includes("/v1/messages")) {
      return new Response(JSON.stringify({
        content: [{ text: JSON.stringify({ pillars: [{ name: "P1" }, { name: "P2" }, { name: "P3" }], competitor_note: "gap" }) }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("content-engine-plan-background")) {
      return new Response(null, { status: 202 });
    }
    return new Response("no", { status: 404 });
  };

  try {
    const started = Date.now();
    const res = await contentEngine(new Request("https://preview.example/api/content-engine", {
      method: "POST",
      headers: { origin: "https://www.aperturecodex.com", "content-type": "application/json" },
      body: JSON.stringify({ company: "Acme", email: "lead@example.com", icp: "CEOs" }),
    }));
    const elapsed = Date.now() - started;
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.pillars.length, 3);
    assert.equal(body.full_plan, undefined);
    assert.ok(elapsed < 5000);
    const trigger = calls.find((c) => c.url.includes("content-engine-plan-background"));
    assert.ok(trigger);
    assert.equal(trigger.url, "https://preview.example/.netlify/functions/content-engine-plan-background");
    assert.ok(trigger.headers["x-content-engine-signature"]);
    assert.equal(verifyPlanTrigger({
      rawBody: trigger.body,
      signature: trigger.headers["x-content-engine-signature"],
      timestamp: trigger.headers["x-content-engine-timestamp"],
      secret: "plan-secret",
    }), true);
    const anthropic = calls.find((c) => c.url.includes("/v1/messages"));
    assert.equal(JSON.parse(anthropic.body).model, "claude-haiku-4-5");
  } finally {
    globalThis.fetch = originalFetch;
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("triggerPlanJob refuses to call the background function without a secret", async () => {
  let called = false;
  const ok = await triggerPlanJob(
    new Request("https://preview.example/api/content-engine"),
    { payload: { company: "Acme" } },
    { env: {}, fetchImpl: async () => { called = true; return new Response(null, { status: 202 }); } },
  );
  assert.equal(ok, false);
  assert.equal(called, false);
});

test("content-engine handler fails clearly when gateway credentials are missing", async () => {
  const prev = {
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
    CONTENT_ENGINE_USE_OWN_KEY: process.env.CONTENT_ENGINE_USE_OWN_KEY,
    Content_engine_Key_3: process.env.Content_engine_Key_3,
  };
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_BASE_URL;
  delete process.env.CONTENT_ENGINE_USE_OWN_KEY;
  process.env.Content_engine_Key_3 = "invalid-own-key";
  try {
    const res = await contentEngine(new Request("https://x/api/content-engine", {
      method: "POST",
      headers: { origin: "https://www.aperturecodex.com", "content-type": "application/json" },
      body: JSON.stringify({ company: "Acme" }),
    }));
    assert.equal(res.status, 502);
    assert.deepEqual(await res.json(), { error: "generation_failed" });
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
