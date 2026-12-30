import { test } from "node:test";
import assert from "node:assert/strict";
import { extractAnthropicText, generateFullPlan } from "../netlify/functions/lib/generate.mjs";

test("extractAnthropicText skips a leading thinking block", () => {
  const data = {
    stop_reason: "end_turn",
    content: [
      { type: "thinking", thinking: "plan the calendar" },
      { type: "text", text: "{\"full_plan\":{\"calendar\":[]}}" },
    ],
  };
  assert.equal(extractAnthropicText(data), "{\"full_plan\":{\"calendar\":[]}}");
});

test("extractAnthropicText still reads a plain text first block", () => {
  const data = { content: [{ type: "text", text: "```json\n{\"pillars\":[]}\n```" }] };
  assert.equal(extractAnthropicText(data), "{\"pillars\":[]}");
});

test("full plan generation parses JSON that follows a thinking block", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({
    stop_reason: "end_turn",
    content: [
      { type: "thinking", thinking: "..." },
      { type: "text", text: JSON.stringify({ pillars: [], competitor_note: "", full_plan: { calendar: [{ week: 1 }] } }) },
    ],
  }), { status: 200, headers: { "content-type": "application/json" } });
  const env = { ANTHROPIC_API_KEY: "gateway", ANTHROPIC_BASE_URL: "https://gateway.example" };
  const result = await generateFullPlan({ company: "Acme" }, "", [], {}, { env, fetchImpl });
  assert.equal(result.full_plan.calendar[0].week, 1);
});
