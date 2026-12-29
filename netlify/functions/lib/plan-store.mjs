// Holds a generated Content Engine plan until it is attached to the Close lead.
//
// The preview page calls /api/content-engine and Webflow sends the form webhook
// independently, so the plan can be generated before or after the lead exists.
// The plan is saved here by email; whichever step happens second attaches it.
//
// Backing store: Netlify Blobs (shared across function instances). If Blobs is
// unavailable, an in-memory map is used (same instance only) and a warning is logged.

const STORE_NAME = "content-engine-plans";
const memory = new Map();
let injected = null;

export function _setStoreForTests(s) { injected = s; }
export function _resetMemory() { memory.clear(); }

async function blobStore() {
  if (injected) return injected;
  try {
    const m = await import("@netlify/blobs");
    return m.getStore({ name: STORE_NAME, consistency: "strong" });
  } catch {
    return null;
  }
}

export function planKey(email) {
  return "plan/" + String(email || "").trim().toLowerCase().replace(/[^a-z0-9@._+-]/g, "_");
}

export async function savePlan(email, record) {
  const key = planKey(email);
  const store = await blobStore();
  if (store) {
    try {
      let prev = null;
      try { prev = await store.get(key, { type: "json" }); } catch { prev = null; }
      const history = Array.isArray(prev?.history) ? prev.history : [];
      if (prev?.markdown) history.push({ generated_at: prev.generated_at, markdown: prev.markdown });
      const next = { ...record, history: history.slice(-4), attached_lead_id: null, attached_at: null };
      await store.setJSON(key, next);
      return true;
    } catch (e) {
      console.log("CE_PLAN_STORE_ERR save", String(e?.message || e).slice(0, 80));
    }
  }
  console.log("CE_PLAN_STORE_WARN blobs_unavailable_using_memory");
  memory.set(key, { ...record, attached_lead_id: null });
  return true;
}

export async function loadPlan(email) {
  const key = planKey(email);
  const store = await blobStore();
  if (store) {
    try {
      const v = await store.get(key, { type: "json" });
      if (v) return v;
    } catch (e) {
      console.log("CE_PLAN_STORE_ERR load", String(e?.message || e).slice(0, 80));
    }
  }
  return memory.get(key) || null;
}

export async function markAttached(email, leadId, now = Date.now()) {
  const key = planKey(email);
  const store = await blobStore();
  if (store) {
    try {
      const v = await store.get(key, { type: "json" });
      if (v) await store.setJSON(key, { ...v, attached_lead_id: leadId, attached_at: new Date(now).toISOString() });
    } catch {}
  }
  const m = memory.get(key);
  if (m) memory.set(key, { ...m, attached_lead_id: leadId });
}
