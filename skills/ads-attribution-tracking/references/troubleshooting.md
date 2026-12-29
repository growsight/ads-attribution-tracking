# Data Quality Monitoring & Troubleshooting Playbook

Use this playbook in Stage 4 or whenever ad platform conversion numbers diverge from Stripe / backend billing truth.

## 1. Key Health Metrics & Thresholds

| Metric | Formula | Healthy Target | Action Trigger |
|---|---|---|---|
| **Server Coverage Rate** | `CAPI/Offline Purchases Sent ÷ Stripe Paid New Conversions` | **≥ 98%** | < 95% → check webhook failures / skipped billing reasons |
| **Duplicate Rate** | `(Total Reported Events − Unique order_ids) ÷ Unique order_ids` | **< 2%** | > 3% → check `event_id` parity & page-reload guards |
| **Meta EMQ (Purchase)** | Events Manager Event Match Quality score | **≥ 7.0 / 10** | < 6.0 → missing `em`, `fbp`/`fbc`, `external_id`, IP, or UA |
| **UTM Campaign Match Rate** | `Paid Landing Sessions with valid campaign_id ÷ Total Paid Landing Sessions` | **≥ 95%** | < 90% → audit `url_tags`, Final URL suffix, or missing ad accounts |
| **Click → Landing Loss** | `(Ad Platform Link Clicks − Tracked Landing Sessions) ÷ Link Clicks` | **< 20–25%** | > 35% → slow landing page, redirect stripping params, or blocked tracker |
| **Value Parity** | `|Reported Revenue − Stripe New-Conversion Revenue| ÷ Stripe Revenue` | **< 3%** | > 5% → cents-vs-dollars bug, tax/discount mismatch, or renewals leaking in |

## 2. Diagnostic Decision Tree

### Symptom A: Under-Reporting (Platform << Stripe Paid Orders)
1. **Run parity check**: `bun skills/ads-attribution-tracking/scripts/check-conversion-parity.ts --truth <stripe.json> --reported <platform.json>`.
2. **Inspect missing `order_id`s**:
   - Are they mostly **Safari / iOS** users? → Browser Pixel blocked by ITP/ad-blocker and server CAPI is missing or failing.
   - Are they **delayed trial-to-paid** conversions (> 7 days after signup)? → Click cookie expired before checkout; ensure click IDs are saved to DB at signup, not read from browser cookie at checkout.
   - Are they **Stripe webhook `invoice.paid`** events? → Webhook handler may only listen to `checkout.session.completed` and miss subscription invoices.
   - Google Offline Import returning `CLICK_NOT_FOUND`? → Upload happened < 6 hours after click, or `gclid` was lowercased/truncated during redirect.

### Symptom B: Over-Reporting / Duplicates (Platform >> Stripe Paid Orders)
1. **Check `event_id` deduplication**:
   - Inspect both browser Pixel network call (`eid` param) and server CAPI payload (`event_id`). They must be character-for-character identical.
   - Verify browser `Purchase` is guarded against `/payment/success` page refreshes and back-button navigation.
2. **Check conversion classification**:
   - Are automatic **subscription renewals** (`billing_reason = subscription_cycle`) firing `Purchase`?
   - Are **`$0` free trials or plan upgrades** firing `Purchase`?
3. **Check Google Ads Primary Actions**:
   - Are **both** Web `gtag` Purchase AND GA4-imported `purchase` AND Server Offline `Purchase` marked as **Primary**? Set only ONE as Primary per funnel stage; demote others to Secondary.
4. **Check Value Multiplier Bug**:
   - Reported revenue is ~100x Stripe revenue → Stripe cents (`3500`) were sent directly instead of dividing by 100 (`35.00`).

### Symptom C: Unmatched Spend / Broken Campaign ROI
1. **Check active ad account inventory**: Are there active agency-held ad accounts spending money that are not authorized/mounted in `tap` or your analytics warehouse?
2. **Check `utm_source` in GA4**: Meta traffic showing under `Paid Other` or `Unassigned` instead of `Paid Social` → `utm_source` was set to `meta` instead of `facebook`.
3. **Check URL cleaning whitelist**: Analytics page URLs fragmented by extra query params → non-standard UTM params were added outside the standard 5 UTMs.
4. **Check literal unexpanded macros**: `utm_campaign={{campaign.name}}` appearing literally in analytics → ad creative was pasted into the wrong field or previewed via non-ad link.

### Symptom D: Cross-Subdomain Attribution Break (`www` → `app`)
1. Check cookie `Domain` attribute: must be `.root-domain` (with leading dot), not `www.root-domain`.
2. Check analytics SDK config: e.g., PostHog must have `cross_subdomain_cookie: true` and the same project token across `www` and `app`.
3. Check OAuth redirects: capture `fbclid`/`gclid`/UTMs on landing before redirecting to Google/GitHub OAuth.

## 3. Timezone Alignment Rule for Reconciliation

- Ad platform daily exports (Meta Insights, Google Ads, GA4) use the **account/property timezone** (e.g., `Asia/Shanghai` or `America/Los_Angeles`), whereas Stripe and backend event logs use **UTC**.
- Always convert UTC billing timestamps to the **ad account's local timezone** before comparing daily totals, and truncate daily parity views to the latest complete day (`T-1` or `T-2`).
