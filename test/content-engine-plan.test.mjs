import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { resolveSource, captureLead } from "../netlify/functions/lib/capture.mjs";
import { formatPlanMarkdown, splitNote, saveAndAttachPlan, attachPendingPlan } from "../netlify/functions/lib/calendar.mjs";
import { _setStoreForTests, _resetMemory, loadPlan } from "../netlify/functions/lib/plan-store.mjs";

function memStore() {
  const m = new Map();
  return {
    async get(k) { return m.has(k) ? JSON.parse(m.get(k)) : null; },
    async setJSON(k, v) { m.set(k, JSON.stringify(v)); },
  };
}

const ENV = { CLOSE_API_KEY: "k", CLOSE_FIELD_LEAD_SOURCE_DETAIL: "cf_src", CE_PLAN_RECHECK_MS: "0" };

function fakeClose({ leads = [] } = {}) {
  const calls = [];
  const impl = async (url, opts = {}) => {
    const u = new URL(url);
    const method = opts.method || "GET";
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    calls.push({ method, path: u.pathname, body });
    const res = (status, data) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
    if (u.pathname === "/api/v1/lead/" && method === "GET") {
      const q = u.searchParams.get("query") || "";
      const email = (q.match(/"([^"]+)"/) || [])[1];
      return res(200, { data: leads.filter((l) => l.contacts.some((c) => c.emails.some((e) => e.email === email))) });
    }
    if (u.pathname === "/api/v1/lead/" && method === "POST") return res(200, { id: "lead_new", contacts: [{ id: "c_new" }] });
    if (method === "PUT") return res(200, {});
    if (u.pathname === "/api/v1/activity/note/") return res(200, {});
    if (u.pathname === "/api/v1/activity/meeting/") return res(200, { data: [] });
    return res(404, {});
  };
  return { impl, calls, leads };
}

const lead = (custom = {}) => ({ id: "lead_ce", status_id: "s", status_label: "Potential", contacts: [{ id: "c1", name: "Jo", emails: [{ email: "jo@example.com" }] }], opportunities: [], custom });

const result = {
  pillars: [{ name: "P1", wedge_type: "Diagnostic wedge", why_it_converts: "why", sample_titles: ["t1", "t2"], cta: "Book" }],
  competitor_note: "Gap vs Rival",
  full_plan: {
    pillars: [{ name: "P1", wedge_type: "Diagnostic wedge", why_it_converts: "why", cta: "Book" }, { name: "P2" }, { name: "P3" }, { name: "P4" }],
    calendar: Array.from({ length: 12 }, (_, i) => ({ week: i + 1, pillar: "P" + ((i % 4) + 1), blog_title: "Blog " + (i + 1), target_keyword: "kw " + (i + 1), funnel_stage: "Awareness", cta: "Book", linkedin_posts: ["L1", "L2", "L3"] })),
    cta_architecture: "Click -> guide -> diagnostic",
    keyword_ideas: [{ keyword: "kw 1", intent: "diagnostic", pillar: "P1" }],
  },
};

beforeEach(() => { _setStoreForTests(memStore()); _resetMemory(); });

test("Content Engine fields are detected as content_engine", () => {
  assert.equal(resolveSource({ c1: "Rival" }), "content_engine");
  assert.equal(resolveSource({ "competitor-1": "Rival" }), "content_engine");
  assert.equal(resolveSource({ icp: "CEOs" }), "content_engine");
  assert.equal(resolveSource({ source: "content_engine" }), "content_engine");
  assert.equal(resolveSource({ industry: "x" }), "ai_visibility");
});

test("full plan markdown includes all 12 weeks and LinkedIn posts", () => {
  const md = formatPlanMarkdown(result, { company: "Acme", c1: "Rival" }, "2026-12-29T00:00:00Z");
  assert.match(md, /full 90-day plan/);
  assert.match(md, /Pillars \(4\)/);
  for (let w = 1; w <= 12; w++) assert.match(md, new RegExp("### Week " + w + " "));
  assert.equal((md.match(/  - L\d/g) || []).length, 36);
  assert.match(md, /CTA architecture/);
  assert.match(md, /Keyword ideas/);
});

test("splitNote splits long plans and keeps all content", () => {
  const text = Array.from({ length: 500 }, (_, i) => "line " + i + " " + "x".repeat(50)).join("\n");
  const parts = splitNote(text, 2000);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.length <= 2000));
  assert.equal(parts.join("\n"), text);
});

test("generation before lead: plan saved, then webhook-created lead gets it", async () => {
  const fc = fakeClose();
  const r = await saveAndAttachPlan({ email: "jo@example.com", company: "Acme" }, result, { env: ENV, fetchImpl: fc.impl });
  assert.deepEqual(r, { saved: true, attached: false });
  assert.ok((await loadPlan("jo@example.com")).markdown.includes("Week 12"));

  const r2 = await captureLead({ email: "jo@example.com", company: "Acme", "competitor-1": "Rival", source: "content_engine" }, { env: ENV, fetchImpl: fc.impl, channel: "webflow:Content Engine Lead" });
  assert.equal(r2.outcome, "created");
  const create = fc.calls.find((c) => c.method === "POST" && c.path === "/api/v1/lead/");
  assert.equal(create.body["custom.cf_src"], "Content Engine");
  const planNotes = fc.calls.filter((c) => c.path === "/api/v1/activity/note/" && /full 90-day plan/.test(c.body.note));
  assert.equal(planNotes.length, 1);
  assert.equal(planNotes[0].body.lead_id, "lead_new");
  assert.equal((await loadPlan("jo@example.com")).attached_lead_id, "lead_new");
});

test("lead before generation: plan attached immediately, source filled if empty", async () => {
  const fc = fakeClose({ leads: [lead()] });
  const r = await saveAndAttachPlan({ email: "JO@example.com", company: "Acme" }, result, { env: ENV, fetchImpl: fc.impl });
  assert.deepEqual(r, { saved: true, attached: true });
  const note = fc.calls.find((c) => c.path === "/api/v1/activity/note/");
  assert.match(note.body.note, /Week 12/);
  const put = fc.calls.find((c) => c.method === "PUT" && c.path === "/api/v1/lead/lead_ce/");
  assert.deepEqual(put.body, { "custom.cf_src": "Content Engine" });
});

test("existing source is not overwritten by plan attach", async () => {
  const fc = fakeClose({ leads: [lead({ cf_src: "Webinar" })] });
  await saveAndAttachPlan({ email: "jo@example.com" }, result, { env: ENV, fetchImpl: fc.impl });
  assert.equal(fc.calls.some((c) => c.method === "PUT"), false);
});

test("already attached plan is not attached twice on repeat submission", async () => {
  const fc = fakeClose({ leads: [lead({ cf_src: "Content Engine" })] });
  await saveAndAttachPlan({ email: "jo@example.com" }, result, { env: ENV, fetchImpl: fc.impl });
  const before = fc.calls.filter((c) => c.path === "/api/v1/activity/note/").length;
  await captureLead({ email: "jo@example.com", source: "content_engine" }, { env: ENV, fetchImpl: fc.impl });
  const planNotes = fc.calls.filter((c) => c.path === "/api/v1/activity/note/" && /full 90-day plan/.test(c.body.note)).length;
  assert.equal(before, 1);
  assert.equal(planNotes, 1);
});

test("long plan is written as several numbered notes", async () => {
  const big = structuredClone(result);
  big.full_plan.cta_architecture = "x";
  big.full_plan.keyword_ideas = Array.from({ length: 60 }, (_, i) => ({ keyword: "keyword " + i + " " + "k".repeat(250), intent: "diagnostic", note: "n".repeat(250) }));
  const fc = fakeClose({ leads: [lead()] });
  await saveAndAttachPlan({ email: "jo@example.com" }, big, { env: ENV, fetchImpl: fc.impl });
  const notes = fc.calls.filter((c) => c.path === "/api/v1/activity/note/");
  assert.ok(notes.length >= 2);
  assert.match(notes[0].body.note, /^\(part 1 of \d+\)/);
});

test("lead-capture path without explicit source still tags Content Engine", async () => {
  const fc = fakeClose();
  await captureLead({ email: "new@example.com", company: "Acme", c1: "Rival", icp: "CEOs" }, { env: ENV, fetchImpl: fc.impl });
  const create = fc.calls.find((c) => c.method === "POST" && c.path === "/api/v1/lead/");
  assert.equal(create.body["custom.cf_src"], "Content Engine");
});

test("attachPendingPlan does nothing when no plan saved", async () => {
  const fc = fakeClose();
  assert.equal(await attachPendingPlan("nobody@example.com", "lead_x", { env: ENV, fetchImpl: fc.impl }), false);
});
