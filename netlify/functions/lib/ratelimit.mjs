// Best-effort rate limiting.
//
// Two layers:
//  1. In-memory sliding window per warm function instance (always on).
//  2. Netlify Blobs fixed window, shared across instances (used when available).
// Plus Netlify's platform rate limiting via `export const config.rateLimit` on each
// function, which is enforced at the CDN before the function runs.

const memory = new Map();

function memoryHit(key, limit, windowMs, now) {
  const arr = (memory.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  memory.set(key, arr);
  if (memory.size > 5000) {
    for (const [k, v] of memory) if (!v.length || now - v[v.length - 1] > windowMs) memory.delete(k);
  }
  return arr.length > limit;
}

let blobStorePromise = null;
async function blobStore() {
  if (!blobStorePromise) {
    blobStorePromise = import("@netlify/blobs")
      .then((m) => m.getStore({ name: "lead-capture-rate-limit", consistency: "strong" }))
      .catch(() => null);
  }
  return blobStorePromise;
}

async function blobHit(key, limit, windowMs, now) {
  const store = await blobStore();
  if (!store) return false;
  try {
    const bucket = Math.floor(now / windowMs);
    const k = key.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 200) + ":" + bucket;
    const cur = Number((await store.get(k)) || 0) + 1;
    await store.set(k, String(cur));
    return cur > limit;
  } catch {
    return false;
  }
}

export function clientIp(req) {
  return (
    req.headers.get("x-nf-client-connection-ip") ||
    (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
    "unknown"
  );
}

// Returns true when the request should be rejected.
export async function isRateLimited(key, { limit = 5, windowMs = 60 * 60 * 1000, now = Date.now(), durable = true } = {}) {
  const mem = memoryHit(key, limit, windowMs, now);
  if (mem) return true;
  if (!durable) return false;
  return blobHit(key, limit, windowMs, now);
}

export function _resetMemory() { memory.clear(); }
