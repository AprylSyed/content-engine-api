# Prepared Webflow changes (NOT applied, NOT published)

Site: 6afce6c0d0497532253d409c (www.aperturecodex.com)

## 1. Content Engine form — add a name field
Form "Content Engine Lead" (page Content Engine) currently has: email, company, website, company-size, competitor-1..3, icp.
- Add a required text input **Name** (name attribute `name`, placeholder "Your name") as the first field in step 1.
- Update the custom script `accontentengineform` so the saved `ceLead` object includes `name: v('name')`. The webhook reads the field from the Webflow submission directly, so this is only needed if the preview should know the name.

## 2. Newsletter opt-in (unticked by default)
On each of the four forms (Revenue Scorecard lead step, AI Visibility lead step, Content Engine Lead, Sale-Readiness Snapshot) add a checkbox:
```html
<label><input type="checkbox" name="newsletter" value="true"> Send me Apryl's Newsletter (optional)</label>
```
Leave it unticked. Browser forms must send `newsletter: true` in the JSON when ticked. Webflow sends checkbox values in the webhook automatically.

## 3. Honeypot
Add a visually hidden text input `hp_field` (tabindex -1, autocomplete off) to the browser forms and include it in the JSON. Optional `form_loaded_at` (Date.now() at render).

## 4. Explicit source
Scorecard should send `"source": "scorecard"`, AI Visibility `"source": "ai_visibility"`. Optional; detection still works without it.

## 5. Booking buttons -> Revenue Engine Diagnostic
Target: https://calendly.com/aprylsyed/revenue-engine-diagonstic
- Revenue Scorecard app (cheery-gingersnap-36bb09.netlify.app, manual Netlify deploy): `const CALENDLY_URL = "https://calendly.com/aprylsyed/website-booking";`
- AI Visibility page: `var CAL='https://calendly.com/aprylsyed/website-booking';` in the inline script, and the three "Book My Deep-Dive" result buttons linking to website-booking.
- Content Engine preview: booking embed uses https://calendly.com/aprylsyed/content-engine-overview — confirm whether this should also change.
Nav/footer "Get a free diagnosis" links are site-wide, not tool buttons; left alone unless asked.

## 6. Webhook
Create via the Webflow API (not the dashboard, which does not sign requests) a `form_submission` webhook to
`https://<deploy-preview-or-production>/api/webflow-webhook`.
Store the returned secret as `WEBFLOW_WEBHOOK_SECRET`.
