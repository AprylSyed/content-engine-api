import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import { isAllowedOrigin, checkOrigin, corsHeaders } from "../netlify/functions/lib/cors.mjs";
import { captureLead, resolveSource, extractSubmission, honeypotTripped, usableContactName } from "../netlify/functions/lib/capture.mjs";
import { _resetMemory, isRateLimited } from "../netlify/functions/lib/ratelimit.mjs";
import { verifyWebflowSignature } from "../netlify/functions/webflow-webhook.mjs";
import leadCapture from "../netlify/functions/lead-capture.mjs";
import webhook from "../netlify/functions/webflow-webhook.mjs";

const ENV = {
  CLOSE_API_KEY: "test-key",
  CLOSE_FIELD_LEAD_SOURCE_DETAIL: "cf_source",
  CLOSE_STATUS_NEW_LEAD: "stat_new",
};

// ---- fake Close ----
function fakeClose({ leads = [], meetings = [] } = {}) {
  const calls = [];
  const impl = async (url, opts = {}) => {
    const u = new URL(url);
    const method = opts.method || "GET";
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    calls.push({ method, path: u.pathname, query: u.searchParams.get("query"), body, host: u.host });
    const res = (status, data) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
    if (u.host === "api.beehiiv.com") return res(201, { data: {} });
    if (u.pathname === "/api/v1/lead/" && method === "GET") {
      const q = u.searchParams.get("query") || "";
      const email = (q.match(/"([^"]+)"/) || [])[1];
      const hit = leads.filter((l) => l.contacts.some((c) => c.emails.some((e) => e.email === email)));
      return res(200, { data: hit });
    }
    if (u.pathname === "/api/v1/lead/" && method === "POST") {
      return res(200, { id: "lead_new", contacts: [{ id: "cont_new", name: body.contacts[0].name || "" }] });
    }
    if (u.pathname.startsWith("/api/v1/lead/") && method === "PUT") return res(200, {});
    if (u.pathname.startsWith("/api/v1/contact/") && method === "PUT") return res(200, {});
    if (u.pathname === "/api/v1/activity/note/") return res(200, { id: "note" });
    if (u.pathname === "/api/v1/activity/meeting/") return res(200, { data: meetings });
    if (u.pathname === "/api/v1/sequence_subscription/") return res(200, { id: "sub_1" });
    return res(404, {});
  };
  return { impl, calls };
}

const existingLead = (over = {}) => ({
  id: "lead_1",
  status_id: "stat_x",
  status_label: "Potential",
  contacts: [{ id: "cont_1", name: "", emails: [{ email: "person@example.com" }] }],
  opportunities: [],
  custom: {},
  ...over,
});

beforeEach(() => _resetMemory());

// ---- CORS ----
test("CORS allows the real domains and the scorecard host", () => {
  for (const o of ["https://www.aperturecodex.com", "https://aperturecodex.com", "https://cheery-gingersnap-36bb09.netlify.app", "https://deploy-preview-3--apeturecodex-content-engine.netlify.app"]) {
    assert.equal(isAllowedOrigin(o), true, o);
    assert.equal(corsHeaders(o)["Access-Control-Allow-Origin"], o);
  }
});

test("CORS does not echo unknown origins", () => {
  assert.equal(isAllowedOrigin("https://evil.example"), false);
  assert.equal(corsHeaders("https://evil.example")["Access-Control-Allow-Origin"], undefined);
  assert.equal(isAllowedOrigin("https://www.aperturecodex.com.evil.example"), false);
});

test("server rejects unknown, missing origins", () => {
  const mk = (h) => new Request("https://x/api/lead-capture", { method: "POST", headers: h });
  assert.equal(checkOrigin(mk({ origin: "https://evil.example" })).ok, false);
  assert.equal(checkOrigin(mk({})).ok, false);
  assert.equal(checkOrigin(mk({ origin: "https://www.aperturecodex.com" })).ok, true);
  assert.equal(checkOrigin(mk({ referer: "https://aperturecodex.com/ai-visibility" })).ok, true);
});

test("lead-capture handler returns 403 for unknown origin and writes nothing", async () => {
  const req = new Request("https://x/api/lead-capture", { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body: JSON.stringify({ email: "a@b.com", source: "scorecard" }) });
  const res = await leadCapture(req);
  assert.equal(res.status, 403);
  assert.equal(res.headers.get("access-control-allow-origin"), null);
});

test("preflight from www.aperturecodex.com succeeds", async () => {
  const res = await leadCapture(new Request("https://x/api/lead-capture", { method: "OPTIONS", headers: { origin: "https://www.aperturecodex.com" } }));
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("access-control-allow-origin"), "https://www.aperturecodex.com");
});

// ---- source ----
test("explicit source wins, detectSource is fallback", () => {
  assert.equal(resolveSource({ source: "ai_visibility", categories: [] }), "ai_visibility");
  assert.equal(resolveSource({ categories: [] }), "scorecard");
  assert.equal(resolveSource({ industry: "x" }), "ai_visibility");
  assert.equal(resolveSource({ source: "Sale-Readiness Snapshot" }), "sale_readiness");
  assert.equal(resolveSource({}), null);
});

test("contact name never becomes the email", () => {
  assert.equal(extractSubmission({ email: "a@b.com" }).name, "");
  assert.equal(extractSubmission({ email: "a@b.com", name: "a@b.com" }).name, "");
  assert.equal(extractSubmission({ email: "a@b.com", name: "not-an-email@still" }).name, "");
  assert.equal(usableContactName("a@b.com", "a@b.com"), "");
  assert.equal(usableContactName("Jane Doe", "jane@example.com"), "Jane Doe");
  assert.equal(extractSubmission({ Email: "A@B.com", Name: "Jo", "Business name": "Jo LLC" }).company, "Jo LLC");
  assert.equal(extractSubmission({ email: "jane@example.com", name: "Jane", "last name": "Doe" }).name, "Jane Doe");
});

// ---- capture ----
test("new lead: created with status, source detail, no enrollment while disabled", async () => {
  const fc = fakeClose();
  const r = await captureLead({ email: "new@example.com", name: "New Person", company: "Acme", source: "scorecard", score: 55 }, { env: ENV, fetchImpl: fc.impl });
  assert.equal(r.status, 200);
  assert.equal(r.outcome, "created");
  const create = fc.calls.find((c) => c.method === "POST" && c.path === "/api/v1/lead/");
  assert.equal(create.body.status_id, "stat_new");
  assert.equal(create.body["custom.cf_source"], "Revenue Scorecard");
  assert.equal(create.body.contacts[0].name, "New Person");
  assert.equal(fc.calls.some((c) => c.path.includes("sequence_subscription")), false);
  const note = fc.calls.find((c) => c.path === "/api/v1/activity/note/");
  assert.match(note.body.note, /enrollment disabled/);
});

test("new lead without a name does not store the email as the name", async () => {
  const fc = fakeClose();
  await captureLead({ email: "ce@example.com", company: "Acme", source: "content_engine" }, { env: ENV, fetchImpl: fc.impl });
  const create = fc.calls.find((c) => c.method === "POST" && c.path === "/api/v1/lead/");
  assert.equal(create.body.contacts[0].name, undefined);
  assert.equal(create.body.name, "Acme");
});

test("email-like name is left blank; proper name is sent for first_name parsing", async () => {
  const missing = fakeClose();
  await captureLead({ email: "blank@example.com", name: "blank@example.com", company: "Acme", source: "scorecard" }, { env: ENV, fetchImpl: missing.impl });
  const createdBlank = missing.calls.find((c) => c.method === "POST" && c.path === "/api/v1/lead/");
  assert.equal(createdBlank.body.contacts[0].name, undefined);

  const named = fakeClose();
  await captureLead({ email: "jane@example.com", name: "Jane Doe", company: "Acme", source: "scorecard" }, { env: ENV, fetchImpl: named.impl });
  const createdNamed = named.calls.find((c) => c.method === "POST" && c.path === "/api/v1/lead/");
  assert.equal(createdNamed.body.contacts[0].name, "Jane Doe");

  const existing = fakeClose({ leads: [existingLead({ contacts: [{ id: "cont_1", name: "person@example.com", emails: [{ email: "person@example.com" }] }] })] });
  await captureLead({ email: "person@example.com", name: "person@example.com", source: "ai_visibility" }, { env: ENV, fetchImpl: existing.impl });
  assert.equal(existing.calls.some((c) => c.method === "PUT" && c.path === "/api/v1/contact/cont_1/"), false);

  const fill = fakeClose({ leads: [existingLead({ contacts: [{ id: "cont_1", name: "person@example.com", emails: [{ email: "person@example.com" }] }] })] });
  await captureLead({ email: "person@example.com", name: "Pat Lee", source: "ai_visibility" }, { env: ENV, fetchImpl: fill.impl });
  const cput = fill.calls.find((c) => c.method === "PUT" && c.path === "/api/v1/contact/cont_1/");
  assert.equal(cput.body.name, "Pat Lee");
});

test("existing lead: note added, source filled only if empty, status untouched, not enrolled", async () => {
  const fc = fakeClose({ leads: [existingLead()] });
  const r = await captureLead({ email: "Person@example.com", name: "Pat", source: "ai_visibility" }, { env: ENV, fetchImpl: fc.impl });
  assert.equal(r.outcome, "existing");
  assert.equal(fc.calls.some((c) => c.method === "POST" && c.path === "/api/v1/lead/"), false);
  const put = fc.calls.find((c) => c.method === "PUT" && c.path === "/api/v1/lead/lead_1/");
  assert.deepEqual(put.body, { "custom.cf_source": "AI Visibility" });
  assert.equal("status_id" in put.body, false);
  const cput = fc.calls.find((c) => c.method === "PUT" && c.path === "/api/v1/contact/cont_1/");
  assert.equal(cput.body.name, "Pat");
  assert.equal(fc.calls.some((c) => c.path.includes("sequence_subscription")), false);
});

test("existing lead with source already set is not overwritten", async () => {
  const fc = fakeClose({ leads: [existingLead({ custom: { cf_source: "Webinar" } })] });
  await captureLead({ email: "person@example.com", source: "scorecard" }, { env: ENV, fetchImpl: fc.impl });
  assert.equal(fc.calls.some((c) => c.method === "PUT" && c.path.startsWith("/api/v1/lead/")), false);
});

test("enrollment when enabled: new sale-readiness lead goes to sale-readiness workflow", async () => {
  const fc = fakeClose();
  const env = { ...ENV, CLOSE_ENROLLMENT_ENABLED: "true", CLOSE_WORKFLOW_SALE_READINESS: "seq_sr", CLOSE_WORKFLOW_CTA: "seq_cta", CLOSE_WORKFLOW_CONTENT_ENGINE: "seq_ce", CLOSE_SENDER_EMAIL: "sender@example.com" };
  await captureLead({ Email: "owner@example.com", Name: "Owner", "Business name": "Biz", source: "sale_readiness" }, { env, fetchImpl: fc.impl });
  const sub = fc.calls.find((c) => c.path === "/api/v1/sequence_subscription/");
  assert.equal(sub.body.sequence_id, "seq_sr");
  assert.equal(sub.body.contact_email, "owner@example.com");
});

test("Content Engine enrollment uses only CLOSE_WORKFLOW_CONTENT_ENGINE, never CTA", async () => {
  const env = {
    ...ENV,
    CLOSE_ENROLLMENT_ENABLED: "true",
    CLOSE_WORKFLOW_CTA: "seq_cta",
    CLOSE_WORKFLOW_CONTENT_ENGINE: "seq_ce",
    CLOSE_WORKFLOW_SALE_READINESS: "seq_sr",
    CLOSE_SENDER_EMAIL: "sender@example.com",
  };

  const browser = fakeClose();
  await captureLead({ email: "ce@example.com", name: "Casey Engine", company: "Acme", source: "content_engine" }, { env, fetchImpl: browser.impl });
  const browserSub = browser.calls.find((c) => c.path === "/api/v1/sequence_subscription/");
  assert.equal(browserSub.body.sequence_id, "seq_ce");
  assert.equal(browser.calls.some((c) => c.path === "/api/v1/sequence_subscription/" && c.body.sequence_id === "seq_cta"), false);

  const webhook = fakeClose();
  await captureLead({ Email: "hook@example.com", Name: "Hook Lead", company: "Acme", source: "content_engine" }, { env, fetchImpl: webhook.impl, channel: "webflow:Content Engine Lead" });
  const webhookSub = webhook.calls.find((c) => c.path === "/api/v1/sequence_subscription/");
  assert.equal(webhookSub.body.sequence_id, "seq_ce");

  const scorecard = fakeClose();
  await captureLead({ email: "sc@example.com", name: "Score Card", source: "scorecard" }, { env, fetchImpl: scorecard.impl });
  assert.equal(scorecard.calls.find((c) => c.path === "/api/v1/sequence_subscription/").body.sequence_id, "seq_cta");
});

test("unset CLOSE_WORKFLOW_CONTENT_ENGINE means Content Engine is not enrolled", async () => {
  const env = {
    ...ENV,
    CLOSE_ENROLLMENT_ENABLED: "true",
    CLOSE_WORKFLOW_CTA: "seq_cta",
    CLOSE_WORKFLOW_SALE_READINESS: "seq_sr",
    CLOSE_SENDER_EMAIL: "sender@example.com",
  };
  const fc = fakeClose();
  await captureLead({ email: "ce@example.com", name: "Casey Engine", source: "content_engine" }, { env, fetchImpl: fc.impl });
  assert.equal(fc.calls.some((c) => c.path.includes("sequence_subscription")), false);
  const note = fc.calls.find((c) => c.path === "/api/v1/activity/note/");
  assert.match(note.body.note, /workflow ID not configured/);

  const webhook = fakeClose();
  await captureLead({ email: "hook@example.com", name: "Hook Lead", source: "content_engine" }, { env, fetchImpl: webhook.impl, channel: "webflow:Content Engine Lead" });
  assert.equal(webhook.calls.some((c) => c.path.includes("sequence_subscription")), false);
});

test("enrollment skips customers, partners, open opportunities and upcoming meetings", async () => {
  const env = { ...ENV, CLOSE_ENROLLMENT_ENABLED: "true", CLOSE_ENROLL_EXISTING: "true", CLOSE_WORKFLOW_CTA: "seq_cta", CLOSE_SENDER_EMAIL: "s@example.com" };
  const cases = [
    { lead: existingLead({ status_label: "Customer" }), meetings: [] },
    { lead: existingLead({ status_label: "Partner" }), meetings: [] },
    { lead: existingLead({ opportunities: [{ status_type: "active" }] }), meetings: [] },
    { lead: existingLead(), meetings: [{ starts_at: new Date(Date.now() + 86400000).toISOString(), status: "upcoming" }] },
  ];
  for (const c of cases) {
    const fc = fakeClose({ leads: [c.lead], meetings: c.meetings });
    await captureLead({ email: "person@example.com", source: "scorecard" }, { env, fetchImpl: fc.impl });
    assert.equal(fc.calls.some((x) => x.path.includes("sequence_subscription")), false, JSON.stringify(c.lead.status_label));
  }
  const ok = fakeClose({ leads: [existingLead()], meetings: [] });
  await captureLead({ email: "person@example.com", source: "scorecard" }, { env, fetchImpl: ok.impl });
  assert.equal(ok.calls.some((x) => x.path.includes("sequence_subscription")), true);
});

test("honeypot drops silently", async () => {
  assert.equal(honeypotTripped({ hp_field: "bot" }), true);
  const fc = fakeClose();
  const r = await captureLead({ email: "bot@example.com", source: "scorecard", hp_field: "spam" }, { env: ENV, fetchImpl: fc.impl });
  assert.equal(r.status, 200);
  assert.equal(r.outcome, "spam_dropped");
  assert.equal(fc.calls.length, 0);
});

test("invalid email rejected; gmail accepted for checklist", async () => {
  const fc = fakeClose();
  assert.equal((await captureLead({ email: "nope", source: "scorecard" }, { env: ENV, fetchImpl: fc.impl })).status, 400);
  const r = await captureLead({ Email: "owner@gmail.com", Name: "O", source: "sale_readiness" }, { env: ENV, fetchImpl: fc.impl });
  assert.equal(r.status, 200);
});

test("Beehiiv failure does not fail the lead; opt-in posts correct payload", async () => {
  const fc = fakeClose();
  let bee = null;
  const impl = async (url, opts) => {
    if (String(url).includes("api.beehiiv.com")) { bee = JSON.parse(opts.body); throw new Error("down"); }
    return fc.impl(url, opts);
  };
  const r = await captureLead({ email: "sub@example.com", source: "content_engine", newsletter: "true" }, { env: { ...ENV, BEEHIIV_API_KEY: "bh" }, fetchImpl: impl });
  assert.equal(r.status, 200);
  assert.equal(bee.utm_source, "Content Engine");
  assert.equal(bee.send_welcome_email, false);
  assert.equal(bee.reactivate_existing, false);
  const note = fc.calls.find((c) => c.path === "/api/v1/activity/note/");
  assert.match(note.body.note, /Beehiiv subscribe failed/);
});

test("no Beehiiv call when box unticked", async () => {
  let called = false;
  const fc = fakeClose();
  const impl = async (url, opts) => { if (String(url).includes("beehiiv")) called = true; return fc.impl(url, opts); };
  await captureLead({ email: "n@example.com", source: "scorecard" }, { env: { ...ENV, BEEHIIV_API_KEY: "bh" }, fetchImpl: impl });
  assert.equal(called, false);
});

test("rate limit trips after the limit", async () => {
  let limited = false;
  for (let i = 0; i < 6; i++) limited = await isRateLimited("t:1", { limit: 5, durable: false });
  assert.equal(limited, true);
});

// ---- webhook ----
test("webflow signature verification", () => {
  const secret = "whsec";
  const body = JSON.stringify({ triggerType: "form_submission" });
  const ts = String(Date.now());
  const sig = crypto.createHmac("sha256", secret).update(ts + ":" + body).digest("hex");
  assert.equal(verifyWebflowSignature({ rawBody: body, signature: sig, timestamp: ts, secret }), true);
  assert.equal(verifyWebflowSignature({ rawBody: body + " ", signature: sig, timestamp: ts, secret }), false);
  assert.equal(verifyWebflowSignature({ rawBody: body, signature: sig, timestamp: ts, secret: "other" }), false);
  const old = String(Date.now() - 10 * 60 * 1000);
  const oldSig = crypto.createHmac("sha256", secret).update(old + ":" + body).digest("hex");
  assert.equal(verifyWebflowSignature({ rawBody: body, signature: oldSig, timestamp: old, secret }), false);
});

test("webhook rejects unsigned requests", async () => {
  process.env.WEBFLOW_WEBHOOK_SECRET = "whsec";
  const res = await webhook(new Request("https://x/api/webflow-webhook", { method: "POST", body: "{}" }));
  assert.equal(res.status, 401);
  delete process.env.WEBFLOW_WEBHOOK_SECRET;
});

test("webhook returns 503 when secret missing", async () => {
  delete process.env.WEBFLOW_WEBHOOK_SECRET;
  const res = await webhook(new Request("https://x/api/webflow-webhook", { method: "POST", body: "{}" }));
  assert.equal(res.status, 503);
});
