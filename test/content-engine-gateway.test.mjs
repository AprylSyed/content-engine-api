import { test } from "node:test";
import assert from "node:assert/strict";

import contentEngine, { DEFAULT_MODEL, resolveAnthropicConfig, callClaude } from "../netlify/functions/content-engine.mjs";

test("default model is an AI Gateway supported Sonnet id", () => {
  assert.equal(DEFAULT_MODEL, "claude-sonnet-5-5");
  assert.equal(resolveAnthropicConfig({ ANTHROPIC_API_KEY: "gw" }).model, "claude-sonnet-5-5");
});

test("gateway is the default and ignores Content_engine_Key_3", () => {
  const cfg = resolveAnthropicConfig({
    ANTHROPIC_API_KEY: "gateway-key",
    ANTHROPIC_BASE_URL: "https://gateway.example/anthropic/",
    Content_engine_Key_3: "invalid-own-key",
  });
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
  });
  assert.equal(cfg.ok, true);
  assert.equal(cfg.mode, "own_key");
  assert.equal(cfg.apiKey, "own-key");
  assert.equal(cfg.baseUrl, "https://api.anthropic.com");
});

test("missing gateway key is a clear config error", () => {
  const cfg = resolveAnthropicConfig({ Content_engine_Key_3: "invalid-own-key" });
  assert.equal(cfg.ok, false);
  assert.match(cfg.error, /ANTHROPIC_API_KEY is not set/);
});

test("callClaude posts to the gateway base URL with the gateway key and Sonnet model", async () => {
  let seen = null;
  const fetchImpl = async (url, opts) => {
    seen = { url, headers: opts.headers, body: JSON.parse(opts.body) };
    return new Response(JSON.stringify({
      content: [{ text: JSON.stringify({ pillars: [], competitor_note: "ok", full_plan: { calendar: [] } }) }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const result = await callClaude(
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
  assert.equal(seen.url, "https://gateway.example/anthropic/v1/messages");
  assert.equal(seen.headers["x-api-key"], "gateway-key");
  assert.equal(seen.body.model, "claude-sonnet-5-5");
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
