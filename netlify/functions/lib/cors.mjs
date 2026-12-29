// Shared CORS + origin enforcement for browser-facing endpoints.
//
// Allowed browser origins:
//   - https://www.aperturecodex.com, https://aperturecodex.com (the live site)
//   - https://cheery-gingersnap-36bb09.netlify.app (Revenue Scorecard iframe host)
//   - the legacy misspelled hosts, which 301 to www.aperturecodex.com today (kept for safety)
//   - Netlify deploy previews / branch deploys of this project (for staging tests)
// Extra origins can be added with ALLOWED_ORIGINS_EXTRA (comma-separated).

const DEFAULT_ORIGINS = [
  "https://www.aperturecodex.com",
  "https://aperturecodex.com",
  "https://cheery-gingersnap-36bb09.netlify.app",
  "https://apeturecodex.com",
  "https://www.apeturecodex.com",
];

const PREVIEW_ORIGIN = /^https:\/\/[a-z0-9-]+--apeturecodex-content-engine\.netlify\.app$/;

export function allowedOrigins(env = process.env) {
  const extra = String(env.ALLOWED_ORIGINS_EXTRA || "")
    .split(",")
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter(Boolean);
  return new Set([...DEFAULT_ORIGINS, ...extra]);
}

export function isAllowedOrigin(origin, env = process.env) {
  if (!origin) return false;
  const o = String(origin).trim().replace(/\/$/, "");
  return allowedOrigins(env).has(o) || PREVIEW_ORIGIN.test(o);
}

export function corsHeaders(origin, env = process.env) {
  const h = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Content-Type": "application/json",
    "Vary": "Origin",
    "Cache-Control": "no-store",
  };
  if (isAllowedOrigin(origin, env)) h["Access-Control-Allow-Origin"] = origin;
  return h;
}

function originOf(url) {
  try { return new URL(url).origin; } catch { return ""; }
}

// Server-side origin check for POSTs. Browsers always send Origin on cross-origin
// POST (and on same-origin POST), so a request with no Origin and no Referer is
// not a browser form and is rejected too.
// Returns { ok: true } or { ok: false, reason }.
export function checkOrigin(req, env = process.env) {
  const origin = req.headers.get("origin");
  if (origin) return isAllowedOrigin(origin, env) ? { ok: true } : { ok: false, reason: "origin_not_allowed" };
  const referer = req.headers.get("referer");
  if (referer) {
    const ro = originOf(referer);
    return isAllowedOrigin(ro, env) ? { ok: true } : { ok: false, reason: "referer_not_allowed" };
  }
  if (String(env.ALLOW_NO_ORIGIN || "").toLowerCase() === "true") return { ok: true };
  return { ok: false, reason: "missing_origin" };
}

export function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers });
}
