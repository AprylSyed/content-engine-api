// ApertureCodex — Webflow form_submission webhook.
// Receives submissions of "Content Engine Lead" and "Sale-Readiness Snapshot"
// from Webflow server-to-server, verifies the signature, and captures the lead.
import crypto from "node:crypto";
import { captureLead, honeypotTripped } from "./lib/capture.mjs";

const MAX_AGE_MS = 5 * 60 * 1000;

export const FORM_SOURCES = {
  "content engine lead": "content_engine",
  "sale-readiness snapshot": "sale_readiness",
  "sale readiness snapshot": "sale_readiness",
};

// Webflow: HMAC-SHA256(secret, timestamp + ":" + rawBody), hex, compared with x-webflow-signature.
// Requests older than 5 minutes are rejected (replay protection).
export function verifyWebflowSignature({ rawBody, signature, timestamp, secret, now = Date.now() }) {
  if (!secret || !signature || !timestamp) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > MAX_AGE_MS) return false;
  const expected = crypto.createHmac("sha256", secret).update(String(timestamp) + ":" + rawBody).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(String(signature).trim().toLowerCase(), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function reply(body, status) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

export default async function handler(req) {
  if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405);

  const secret = process.env.WEBFLOW_WEBHOOK_SECRET || "";
  if (!secret) {
    console.log("WEBFLOW_WEBHOOK_ERR secret_not_configured");
    return reply({ error: "webhook_unavailable" }, 503);
  }

  const rawBody = await req.text();
  if (rawBody.length > 50_000) return reply({ error: "payload_too_large" }, 413);
  const ok = verifyWebflowSignature({
    rawBody,
    signature: req.headers.get("x-webflow-signature"),
    timestamp: req.headers.get("x-webflow-timestamp"),
    secret,
  });
  if (!ok) return reply({ error: "invalid_signature" }, 401);

  let evt;
  try { evt = JSON.parse(rawBody); } catch { return reply({ error: "invalid_json" }, 400); }

  if (evt?.triggerType && evt.triggerType !== "form_submission") return reply({ ok: true, ignored: "trigger" }, 200);
  const payload = evt?.payload || {};
  const siteId = process.env.WEBFLOW_SITE_ID || "6afce6c0d0497532253d409c";
  if (payload.siteId && payload.siteId !== siteId) return reply({ ok: true, ignored: "site" }, 200);

  const formName = String(payload.name || "").trim().toLowerCase();
  const source = FORM_SOURCES[formName];
  // Always 200 for ignored forms so Webflow doesn't retry.
  if (!source) return reply({ ok: true, ignored: "form" }, 200);

  const data = payload.data && typeof payload.data === "object" ? payload.data : {};
  if (honeypotTripped(data)) return reply({ ok: true }, 200);

  const submission = {
    ...data,
    source,
    submittedAt: payload.submittedAt,
    c1: data["competitor-1"] ?? data.c1,
    c2: data["competitor-2"] ?? data.c2,
    c3: data["competitor-3"] ?? data.c3,
    size: data["company-size"] ?? data.size,
  };
  const r = await captureLead(submission, { channel: "webflow:" + payload.name });
  if (r.status >= 500) {
    console.log("WEBFLOW_WEBHOOK_ERR capture", r.status, source);
    // Non-200 makes Webflow retry (up to 3 times).
    return reply({ error: "capture_failed" }, 502);
  }
  // Invalid email etc.: acknowledge so Webflow doesn't retry a submission that can't succeed.
  return reply({ ok: r.status === 200, outcome: r.outcome }, 200);
}

export const config = {
  path: "/api/webflow-webhook",
  rateLimit: {
    windowLimit: 60,
    windowSize: 60,
    aggregateBy: ["ip", "domain"],
  },
};
