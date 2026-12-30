// ApertureCodex — lead capture for Revenue Scorecard + AI Visibility
// (and any page that posts an explicit `source`).
import { corsHeaders, checkOrigin, json } from "./lib/cors.mjs";
import { clientIp, isRateLimited } from "./lib/ratelimit.mjs";
import { captureLead } from "./lib/capture.mjs";

const MAX_BODY = 20_000;

export default async function handler(req) {
  const origin = req.headers.get("origin") || "";
  const headers = corsHeaders(origin);
  if (req.method === "OPTIONS") {
    return new Response(null, { status: origin && !headers["Access-Control-Allow-Origin"] ? 403 : 204, headers });
  }
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, headers);

  const oc = checkOrigin(req);
  if (!oc.ok) return json({ error: "forbidden" }, 403, headers);

  const ip = clientIp(req);
  if (await isRateLimited("lead:" + ip, { limit: Number(process.env.RATE_LIMIT_PER_HOUR || 5) })) {
    return json({ error: "rate_limited" }, 429, { ...headers, "Retry-After": "3600" });
  }

  const raw = await req.text();
  if (raw.length > MAX_BODY) return json({ error: "payload_too_large" }, 413, headers);
  let p;
  try { p = JSON.parse(raw); } catch { p = null; }
  if (!p || typeof p !== "object") return json({ error: "invalid_json" }, 400, headers);

  const r = await captureLead(p, { channel: "browser" });
  return json(r.body, r.status, headers);
}

export const config = {
  path: "/api/lead-capture",
  rateLimit: {
    windowLimit: 20,
    windowSize: 60,
    aggregateBy: ["ip", "domain"],
  },
};
