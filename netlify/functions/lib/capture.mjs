import { attachPendingPlan } from "./calendar.mjs";
// Shared lead-capture logic for all four ApertureCodex forms:
//   Revenue Scorecard, AI Visibility, Content Engine, Sale-Readiness Snapshot.
//
// Flow: validate -> look up the email in Close -> create or update (note only) ->
// optional explicit workflow enrollment (off unless CLOSE_ENROLLMENT_ENABLED=true) ->
// optional Beehiiv opt-in (never fails the lead).

export const SOURCES = {
  scorecard: { detail: "Revenue Scorecard", label: "Revenue Scorecard", workflow: "cta" },
  ai_visibility: { detail: "AI Visibility", label: "AI Visibility", workflow: "cta" },
  content_engine: { detail: "Content Engine", label: "Content Engine", workflow: "content_engine" },
  sale_readiness: { detail: "Sale-Readiness Checklist", label: "Sale-Readiness Snapshot", workflow: "sale_readiness" },
};

const SOURCE_ALIASES = {
  scorecard: "scorecard",
  revenue_scorecard: "scorecard",
  "revenue scorecard": "scorecard",
  "revenue growth scorecard": "scorecard",
  ai_visibility: "ai_visibility",
  "ai visibility": "ai_visibility",
  "ai visibility assessment": "ai_visibility",
  content_engine: "content_engine",
  "content engine": "content_engine",
  sale_readiness: "sale_readiness",
  "sale-readiness": "sale_readiness",
  "sale readiness": "sale_readiness",
  "sale-readiness snapshot": "sale_readiness",
  "sale-readiness checklist": "sale_readiness",
};

export function normalizeSource(s) {
  if (!s) return null;
  return SOURCE_ALIASES[String(s).trim().toLowerCase()] || null;
}

// Fallback for older pages that don't send an explicit `source`.
export function detectSource(p) {
  if (p.top_fixes || p.weakest || p.categories) return "scorecard";
  if (p.industry || p.goal || p.deal) return "ai_visibility";
  // Content Engine form fields (browser names and Webflow display names).
  if (p.c1 || p.c2 || p.c3 || p.icp || p["competitor-1"] || p["competitor-2"] || p["competitor-3"] || p["company-size"]) return "content_engine";
  return null;
}

export function resolveSource(p, fallback = null) {
  return normalizeSource(p.source) || detectSource(p) || fallback;
}

const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;

export function normalizeEmail(e) {
  const s = String(e || "").trim().toLowerCase();
  return EMAIL_RE.test(s) && s.length <= 254 ? s : null;
}

export function cleanText(v, max = 500) {
  if (v === undefined || v === null) return "";
  if (typeof v === "object") return "";
  return String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max);
}

export function normalizeUrl(u) {
  let s = cleanText(u, 300);
  if (!s) return undefined;
  if (!/^https?:\/\//i.test(s)) s = "https://" + s;
  try {
    const url = new URL(s);
    if (!/^https?:$/.test(url.protocol) || !url.hostname.includes(".")) return undefined;
    return url.toString();
  } catch { return undefined; }
}

export function isTruthy(v) {
  if (v === true) return true;
  const s = String(v ?? "").trim().toLowerCase();
  return ["true", "1", "yes", "on", "checked"].includes(s);
}

// Hidden field that humans never fill. Bots that auto-fill every input do.
export const HONEYPOT_FIELDS = ["hp_field", "_gotcha", "website_confirm"];
export function honeypotTripped(p) {
  return HONEYPOT_FIELDS.some((f) => cleanText(p?.[f], 200) !== "");
}

// Minimum time between form render and submit (bots submit instantly).
// Only enforced when the page sends `form_loaded_at` (ms epoch).
export function tooFast(p, env = process.env, now = Date.now()) {
  const min = Number(env.MIN_SUBMIT_MS ?? 2500);
  const t = Number(p?.form_loaded_at);
  if (!min || !Number.isFinite(t) || t <= 0) return false;
  return now - t < min;
}

// Pick a field from a payload that may use several spellings (Webflow uses display names).
export function pick(obj, names) {
  if (!obj || typeof obj !== "object") return "";
  const lower = {};
  for (const [k, v] of Object.entries(obj)) lower[k.toLowerCase().replace(/[\s_-]+/g, "")] = v;
  for (const n of names) {
    const v = lower[n.toLowerCase().replace(/[\s_-]+/g, "")];
    if (v !== undefined && v !== null && String(v).trim() !== "") return v;
  }
  return "";
}

// Contact names must be a real person name so Close can parse {{contact.first_name}}.
// Missing values and anything that looks like an email stay blank.
export function usableContactName(value, email = "") {
  const name = cleanText(value, 120);
  if (!name) return "";
  if (name.includes("@")) return "";
  if (email && name.toLowerCase() === String(email).trim().toLowerCase()) return "";
  return name;
}

export function extractSubmission(p) {
  const email = normalizeEmail(pick(p, ["email", "Email", "Email Address", "e-mail"]));
  let name = usableContactName(pick(p, ["name", "full name", "fullname", "your name", "first name"]), email);
  const last = usableContactName(pick(p, ["last name"]), email);
  if (last && !name.toLowerCase().includes(last.toLowerCase())) name = usableContactName((name + " " + last).trim(), email);
  const company = cleanText(pick(p, ["company", "business name", "business", "company name"]), 200);
  return { email, name, company };
}

function cfg(env) {
  return {
    closeKey: env.CLOSE || env.CLOSE_API_KEY || "",
    sourceFieldId: env.CLOSE_FIELD_LEAD_SOURCE_DETAIL || "",
    optInFieldId: env.CLOSE_FIELD_NEWSLETTER_OPT_IN || "",
    newLeadStatusId: env.CLOSE_STATUS_NEW_LEAD || env.CTA_STATUS_ID || "stat_kD3EJtweIOIn3uMxSqshHNh5bVOxnNSyWZIeEzH1hi1",
    enrollmentEnabled: String(env.CLOSE_ENROLLMENT_ENABLED || "").toLowerCase() === "true",
    enrollExisting: String(env.CLOSE_ENROLL_EXISTING || "").toLowerCase() === "true",
    workflows: {
      cta: env.CLOSE_WORKFLOW_CTA || "",
      sale_readiness: env.CLOSE_WORKFLOW_SALE_READINESS || "",
      content_engine: env.CLOSE_WORKFLOW_CONTENT_ENGINE || "",
    },
    senderAccountId: env.CLOSE_SENDER_ACCOUNT_ID || "",
    senderName: env.CLOSE_SENDER_NAME || "Apryl Syed",
    senderEmail: env.CLOSE_SENDER_EMAIL || "",
    protectedStatusIds: String(env.CLOSE_PROTECTED_STATUS_IDS || "").split(",").map((s) => s.trim()).filter(Boolean),
    beehiivKey: env.BEEHIIV_API_KEY || "",
    beehiivPub: env.BEEHIIV_PUBLICATION_ID || "pub_9a6f3738-c5a2-42f9-85b3-0c5718896807",
  };
}

function closeClient(key, fetchImpl) {
  const auth = "Basic " + Buffer.from(key + ":").toString("base64");
  return async function call(method, path, body) {
    const res = await fetchImpl("https://api.close.com/api/v1" + path, {
      method,
      headers: { Authorization: auth, "Content-Type": "application/json", Accept: "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = null;
    const text = await res.text().catch(() => "");
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    return { ok: res.ok, status: res.status, data };
  };
}

function quote(s) { return '"' + String(s).replace(/["\\]/g, "") + '"'; }

export async function findLeadByEmail(close, email) {
  const fields = "id,display_name,status_id,status_label,contacts,opportunities,custom";
  const queries = ["email_address:" + quote(email), "email:" + quote(email)];
  for (const q of queries) {
    const r = await close("GET", "/lead/?_limit=20&_fields=" + fields + "&query=" + encodeURIComponent(q));
    if (!r.ok) continue;
    const leads = r.data?.data || [];
    const match = leads.find((l) =>
      (l.contacts || []).some((c) => (c.emails || []).some((e) => String(e.email || "").trim().toLowerCase() === email))
    );
    if (match) return match;
    // If the query worked but nothing matched exactly, trust "no match" only for the first syntax.
    if (r.ok && q === queries[0] && leads.length === 0) return null;
  }
  return null;
}

function contactForEmail(lead, email) {
  return (lead.contacts || []).find((c) => (c.emails || []).some((e) => String(e.email || "").trim().toLowerCase() === email)) || (lead.contacts || [])[0] || null;
}

function customValue(lead, fieldId) {
  if (!fieldId) return undefined;
  if (lead.custom && lead.custom[fieldId] !== undefined) return lead.custom[fieldId];
  return lead["custom." + fieldId];
}

async function hasUpcomingMeeting(close, leadId, now) {
  const r = await close("GET", "/activity/meeting/?lead_id=" + encodeURIComponent(leadId) + "&_limit=100");
  if (!r.ok) return true; // fail safe: if we can't tell, don't enroll
  return (r.data?.data || []).some((m) => {
    const status = String(m.status || "").toLowerCase();
    if (["canceled", "cancelled", "declined-by-org", "declined-by-lead"].includes(status)) return false;
    const start = Date.parse(m.starts_at || m.date || "");
    return Number.isFinite(start) && start > now;
  });
}

export function protectedReason(lead, c) {
  const label = String(lead.status_label || "").toLowerCase();
  if (c.protectedStatusIds.includes(lead.status_id)) return "protected status";
  if (/customer|sold/.test(label)) return "customer";
  if (/partner/.test(label)) return "partner";
  const openOpp = (lead.opportunities || []).some((o) => String(o.status_type || "").toLowerCase() === "active");
  if (openOpp) return "open opportunity";
  return null;
}

function detailLines(p, sourceKey) {
  const src = SOURCES[sourceKey];
  const lines = ["WEBSITE FORM — " + src.label];
  const add = (label, v) => { const s = Array.isArray(v) ? v.map((x) => cleanText(typeof x === "object" ? (x.name ? x.name + " " + (x.pct ?? "") : JSON.stringify(x)) : x, 200)).join(" · ") : cleanText(v, 1000); if (s) lines.push(label + ": " + s); };
  add("Name", extractSubmission(p).name);
  add("Company", extractSubmission(p).company);
  add("Website", p.website);
  add("Score", p.score);
  add("Weakest area", p.weakest);
  add("Category scores", p.categories);
  add("Top ranked fixes", p.top_fixes);
  add("Industry", p.industry);
  add("Avg deal size", p.deal);
  add("Growth goal", p.goal);
  add("Company size", pick(p, ["size", "company-size", "company size"]));
  const comps = [p.c1, p.c2, p.c3, p["competitor-1"], p["competitor-2"], p["competitor-3"]].filter(Boolean);
  if (comps.length) add("Competitors", comps);
  add("ICP", p.icp);
  if (Array.isArray(p.pillars)) {
    lines.push("", "GENERATED PREVIEW PILLARS:");
    p.pillars.forEach((x, i) => lines.push((i + 1) + ". " + cleanText(x?.name, 200) + (x?.wedge_type ? " [" + cleanText(x.wedge_type, 80) + "]" : "")));
  }
  lines.push("Submitted: " + (cleanText(p.ts || p.submittedAt, 40) || new Date().toISOString()));
  return lines;
}

async function addNote(close, leadId, text) {
  const r = await close("POST", "/activity/note/", { lead_id: leadId, note: text });
  return r.ok;
}

async function enroll(close, c, { workflowId, contact, email }) {
  if (!workflowId) return "not enrolled (workflow ID not configured)";
  if (!c.senderEmail) return "not enrolled (sender email not configured)";
  const body = {
    sequence_id: workflowId,
    contact_id: contact?.id,
    contact_email: email,
    sender_name: c.senderName,
    sender_email: c.senderEmail,
  };
  if (c.senderAccountId) body.sender_account_id = c.senderAccountId;
  const r = await close("POST", "/sequence_subscription/", body);
  if (r.ok) return "enrolled (subscription " + (r.data?.id || "created") + ")";
  return "enrollment failed (HTTP " + r.status + ")";
}

async function beehiivSubscribe(c, email, sourceKey, fetchImpl) {
  if (!c.beehiivKey) return "Beehiiv opt-in received, not subscribed (BEEHIIV_API_KEY not configured)";
  try {
    const res = await fetchImpl("https://api.beehiiv.com/v2/publications/" + c.beehiivPub + "/subscriptions", {
      method: "POST",
      headers: { Authorization: "Bearer " + c.beehiivKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        utm_source: SOURCES[sourceKey].label,
        utm_medium: "website",
        reactivate_existing: false,
        send_welcome_email: false,
      }),
    });
    return res.ok ? "subscribed to Beehiiv newsletter" : "Beehiiv subscribe failed (HTTP " + res.status + ")";
  } catch {
    return "Beehiiv subscribe failed (network error)";
  }
}

/**
 * Capture one submission.
 * @returns {{ status: number, body: object, outcome?: string }}
 */
export async function captureLead(payload, { sourceFallback = null, env = process.env, fetchImpl = fetch, now = Date.now(), channel = "browser" } = {}) {
  const p = payload && typeof payload === "object" ? payload : {};
  const c = cfg(env);

  if (honeypotTripped(p) || tooFast(p, env, now)) {
    // Pretend success so bots don't adapt; nothing is written.
    console.log("LEAD_CAPTURE_SPAM_DROPPED", channel);
    return { status: 200, body: { ok: true }, outcome: "spam_dropped" };
  }

  const { email, name, company } = extractSubmission(p);
  if (!email) return { status: 400, body: { error: "invalid_email" }, outcome: "invalid" };

  const sourceKey = resolveSource(p, sourceFallback);
  if (!sourceKey) return { status: 400, body: { error: "unknown_source" }, outcome: "invalid" };
  const src = SOURCES[sourceKey];

  if (!c.closeKey) {
    console.log("LEAD_CAPTURE_ERR close_not_configured");
    return { status: 500, body: { error: "capture_unavailable" }, outcome: "error" };
  }
  const close = closeClient(c.closeKey, fetchImpl);
  const optIn = isTruthy(pick(p, ["newsletter", "newsletter_opt_in", "beehiiv_opt_in", "newsletter opt-in"]));

  try {
    const existing = await findLeadByEmail(close, email);
    let leadId, contact, outcome, noteTail = [];

    if (existing) {
      leadId = existing.id;
      contact = contactForEmail(existing, email);
      outcome = "existing";
      const updates = {};
      const currentDetail = customValue(existing, c.sourceFieldId);
      if (c.sourceFieldId && (currentDetail === undefined || currentDetail === null || currentDetail === "")) {
        updates["custom." + c.sourceFieldId] = src.detail;
      }
      // Fill a missing or email-like contact name with a real name. Never write an email.
      const existingName = usableContactName(contact?.name, email);
      if (name && contact && !existingName && contact.id) {
        const cr = await close("PUT", "/contact/" + contact.id + "/", { name });
        if (!cr.ok) noteTail.push("Could not fill contact name (HTTP " + cr.status + ")");
      }
      if (optIn && c.optInFieldId) updates["custom." + c.optInFieldId] = new Date(now).toISOString();
      if (Object.keys(updates).length) {
        const ur = await close("PUT", "/lead/" + leadId + "/", updates);
        if (!ur.ok) noteTail.push("Could not update lead fields (HTTP " + ur.status + ")");
      }
      let skip = protectedReason(existing, c);
      if (!skip && (await hasUpcomingMeeting(close, leadId, now))) skip = "upcoming meeting";
      if (!skip && !c.enrollExisting) skip = "existing lead (repeat submissions are not enrolled)";
      if (c.enrollmentEnabled && !skip) {
        noteTail.push("Workflow: " + (await enroll(close, c, { workflowId: c.workflows[src.workflow], contact, email })));
      } else {
        noteTail.push("Workflow: not enrolled" + (skip ? " — " + skip : " — enrollment disabled"));
      }
    } else {
      const body = {
        name: company || name || "Website lead (" + src.label + ")",
        status_id: c.newLeadStatusId,
        url: normalizeUrl(p.website),
        contacts: [{ name: name || undefined, emails: [{ email, type: "office" }] }],
      };
      if (c.sourceFieldId) body["custom." + c.sourceFieldId] = src.detail;
      if (optIn && c.optInFieldId) body["custom." + c.optInFieldId] = new Date(now).toISOString();
      const lr = await close("POST", "/lead/", body);
      if (!lr.ok || !lr.data?.id) throw new Error("close lead create HTTP " + lr.status);
      leadId = lr.data.id;
      contact = (lr.data.contacts || [])[0] || null;
      outcome = "created";
      if (c.enrollmentEnabled) {
        noteTail.push("Workflow: " + (await enroll(close, c, { workflowId: c.workflows[src.workflow], contact, email })));
      } else {
        noteTail.push("Workflow: not enrolled — enrollment disabled");
      }
    }

    if (optIn) {
      const b = await beehiivSubscribe(c, email, sourceKey, fetchImpl);
      noteTail.push("Newsletter: " + b + " (opt-in " + new Date(now).toISOString() + ")");
    }

    const lines = detailLines(p, sourceKey);
    if (existing) lines.push("", "Repeat submission: existing lead kept its status" + (c.sourceFieldId ? "" : "") + ".");
    if (!c.sourceFieldId) lines.push("Lead Source Detail field not configured; source recorded here only: " + src.detail);
    lines.push(...noteTail, "Channel: " + channel);
    await addNote(close, leadId, lines.join("\n"));

    // Content Engine: attach a plan that was generated before this lead existed.
    if (sourceKey === "content_engine") {
      await attachPendingPlan(email, leadId, { env, fetchImpl, now });
    }

    return { status: 200, body: { ok: true }, outcome };
  } catch (e) {
    // Log the stage only, never payloads, keys or Close response bodies.
    console.log("LEAD_CAPTURE_ERR", sourceKey, String(e?.message || e).replace(/[^\w\s]/g, "").slice(0, 80));
    return { status: 502, body: { error: "capture_failed" }, outcome: "error" };
  }
}
