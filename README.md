# content-engine-api

Backend for the ApertureCodex website tools (Netlify project `apeturecodex-content-engine`).

| Endpoint | Caller | Purpose |
|---|---|---|
| `POST /api/lead-capture` | Revenue Scorecard (iframe on cheery-gingersnap-36bb09.netlify.app), AI Visibility | Capture the lead in Close |
| `POST /api/content-engine` | Content Engine preview page | Generate preview pillars synchronously; the full 90-day plan is generated in the background |
| `POST /api/webflow-webhook` | Webflow `form_submission` webhook | Capture "Content Engine Lead" and "Sale-Readiness Snapshot" submissions |

Functions live in `netlify/functions`; only `public/` is published, so source files are not served.

## Behaviour
- **CORS / origin check.** Browser endpoints allow `https://www.aperturecodex.com`, `https://aperturecodex.com`, the scorecard host, the legacy misspelled hosts (they redirect to www today) and this project's deploy previews. Unknown origins get no CORS header, and POSTs from unknown or missing origins are rejected with 403.
- **Bot protection.** Hidden honeypot field (`hp_field`), optional minimum fill time (`form_loaded_at`), per-IP rate limit (in memory + Netlify Blobs), plus Netlify platform rate limits on each function. Turnstile can be added on the pages later.
- **Dedupe.** Looks up the email in Close first. Existing lead: adds a note, fills *Lead Source Detail* only if empty, fills the contact name only if blank or email-like, never changes status. New lead: created with the configured new-lead status and source.
- **Enrollment** is explicit (`POST /sequence_subscription/`) and **off unless `CLOSE_ENROLLMENT_ENABLED=true`**. Existing leads are not enrolled unless `CLOSE_ENROLL_EXISTING=true`. Customers, partners, leads with an active opportunity, and leads with an upcoming meeting are never enrolled. The result is written in the note.
- **Workflow routing.** Revenue Scorecard and AI Visibility use `CLOSE_WORKFLOW_CTA`. Content Engine uses only `CLOSE_WORKFLOW_CONTENT_ENGINE` (never CTA). Sale-Readiness uses `CLOSE_WORKFLOW_SALE_READINESS`. If the matching workflow ID is unset, that lead is not enrolled.
- **Beehiiv.** If `newsletter` is ticked, subscribes after the Close write with `send_welcome_email: false`. A Beehiiv failure never fails the lead.
- **Contact names.** The email is never stored as the name. If the name is missing or contains `@`, the contact name is left blank. A provided person name is written so Close can parse `{{contact.first_name}}`.
- **Content Engine generation.** `/api/content-engine` returns only the small preview pillars, using AI Gateway model `claude-haiku-4-5` and a short timeout so the browser response stays inside the sync limit. It then invokes `content-engine-plan-background` with a signed internal request. The background function generates the full 90-day plan with `claude-sonnet-5-5`, stores it in Netlify Blobs by email, and attaches it to the Close lead when that lead exists or is created later. `Content_engine_Key_3` is used only when `CONTENT_ENGINE_USE_OWN_KEY=true`.

## Payload (browser forms)
```json
{ "source": "scorecard | ai_visibility | content_engine | sale_readiness",
  "email": "...", "name": "...", "company": "...", "website": "...",
  "newsletter": false, "hp_field": "", "form_loaded_at": 1767000000000 }
```
Older pages without `source` still work: scorecard/AI Visibility are detected from their fields.

## Environment variables
| Name | Required | Notes |
|---|---|---|
| `CLOSE` or `CLOSE_API_KEY` | yes | already set |
| `CLOSE_FIELD_LEAD_SOURCE_DETAIL` | when created | cf_ id of *Lead Source Detail*; until set, source is written in the note only |
| `CLOSE_FIELD_NEWSLETTER_OPT_IN` | optional | cf_ id (date/text) to store opt-in time; otherwise opt-in time is in the note |
| `CLOSE_STATUS_NEW_LEAD` | optional | defaults to existing "CTA Lead - No Booking Yet" |
| `CLOSE_ENROLLMENT_ENABLED` | optional | default off. Keep off until emails are approved and workflows checked |
| `CLOSE_ENROLL_EXISTING` | optional | default off |
| `CLOSE_WORKFLOW_CTA` | for enrollment | seq_ id for Scorecard / AI Visibility only |
| `CLOSE_WORKFLOW_CONTENT_ENGINE` | for enrollment | seq_ id for Content Engine only; if unset, Content Engine leads are not enrolled |
| `CLOSE_WORKFLOW_SALE_READINESS` | for enrollment | seq_ id for Sale-Readiness |
| `CLOSE_SENDER_ACCOUNT_ID`, `CLOSE_SENDER_NAME`, `CLOSE_SENDER_EMAIL` | for enrollment | sender for workflow emails |
| `CLOSE_PROTECTED_STATUS_IDS` | optional | extra status ids never to enroll |
| `WEBFLOW_WEBHOOK_SECRET` | for webhook | secret of the API-created Webflow webhook |
| `WEBFLOW_SITE_ID` | optional | defaults to 6afce6c0d0497532253d409c |
| `BEEHIIV_API_KEY` | for newsletter | Beehiiv API key |
| `BEEHIIV_PUBLICATION_ID` | optional | defaults to pub_9a6f3738-c5a2-42f9-85b3-0c5718896807 |
| `ALLOWED_ORIGINS_EXTRA` | optional | comma-separated extra origins (e.g. a Webflow staging domain) |
| `RATE_LIMIT_PER_HOUR` | optional | default 5 per IP |
| `ANTHROPIC_API_KEY` | for previews | injected by Netlify AI Gateway unless you set your own Anthropic key |
| `ANTHROPIC_BASE_URL` | for previews | injected by Netlify AI Gateway; falls back to `https://api.anthropic.com` |
| `MODEL` / `CONTENT_ENGINE_PLAN_MODEL` | optional | full-plan model, defaults to `claude-sonnet-5-5` |
| `CONTENT_ENGINE_PREVIEW_MODEL` | optional | preview model, defaults to `claude-haiku-4-5` |
| `CONTENT_ENGINE_PREVIEW_MAX_TOKENS` | optional | default 1200 |
| `CONTENT_ENGINE_MAX_TOKENS` | optional | full-plan default 8000 |
| `CONTENT_ENGINE_TIMEOUT_MS` | optional | preview Anthropic timeout, default 12000 |
| `CONTENT_ENGINE_PLAN_TIMEOUT_MS` | optional | background plan timeout, default 120000 |
| `CONTENT_ENGINE_PLAN_SECRET` | optional | shared secret for the background trigger; if unset, derived from `CLOSE` / `CLOSE_API_KEY` |
| `CONTENT_ENGINE_USE_OWN_KEY` | optional | default off. Set `true` only to use `Content_engine_Key_3` instead of AI Gateway |
| `Content_engine_Key_3` | only with own-key flag | ignored unless `CONTENT_ENGINE_USE_OWN_KEY=true` |

## Tests
`npm install && npm test`
