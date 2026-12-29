---
name: ads-attribution-tracking
description: >
  Configure, audit, verify, and troubleshoot paid ad attribution and conversion tracking
  across Meta Ads, Google Ads, TikTok Ads, and X Ads—covering click-to-Stripe identity
  stitching, Pixel/CAPI, Google Tag/Enhanced Conversions/Offline Import, UTM standards,
  event deduplication, and data quality monitoring. Use when setting up a new ad account's
  attribution, auditing existing tracking for reuse vs. new additions, generating developer
  specs for server-side conversion feedback loops, or diagnosing missing, duplicated, or
  unmatched ad conversions.
---

# Ads Attribution & Tracking

Equip the agent to act as a senior growth & attribution engineer: inspect what already exists, reuse sound infrastructure, execute permitted changes via API/CLI/browser, hand off clear manual steps and zero-experience developer specs for everything else, and verify the end-to-end conversion signal.

## Core Goal

Deliver **accurate, complete, timely, deduplicated real conversion signals** (especially real paid Stripe revenue) back to ad platforms so bidding algorithms optimize on truth rather than noisy proxy events.

## Capability Probing & Execution Hierarchy

Before touching any external system or promising automation, probe what tools exist in the current environment and choose the highest-trust execution path available:

| Priority | Execution Layer | Probe Command / Check | Best Used For |
|---|---|---|---|
| **1 (Preferred)** | **`growsight/tap` CLI** | `command -v tap && tap project.list "{}"` | Credential-isolated reads/writes for `meta/graph` (Pixel, CAPI, AdAccount, Insights), `google/ads` (GAQL, ConversionActions, Offline Upload), `google/analytics` (GA4), and `posthog`. Never exposes raw tokens. |
| **2** | **Official MCP / Direct REST** | Check configured MCP servers or scoped env vars | When `tap` is not installed but official platform MCPs or API credentials exist. |
| **3** | **Browser Automation** | Check available browser tool (e.g., Playwright / Chrome) | UI-only steps (Business Portfolio asset sharing, GTM publish, Events Manager test tab) when logged in. |
| **4 (Always safe)** | **Codebase + Local Scripts + Handoff Docs** | `bun` / file tools | Auditing repos, writing code/PRs, running bundled verification scripts, producing exact manual steps and dev specs. |

**Hard rules on permissions and writes:**
- Never assume write access to agency-owned ad accounts (e.g., Bluefocus / WestWin / partner-owned portfolios). Check ownership first; if agency-owned, route account-level changes to the **Manual / Agency Action** list.
- Never modify live ads' URL parameters in bulk without warning that editing existing Meta ads can trigger re-review and reset the learning phase. Default to: **apply to new ads immediately; migrate live ads in batches**.
- Before any write mutation in `tap` (any op marked `w`), inspect remote state first and confirm scope.

## 5-Stage Workflow

Execute stages in order. Skip only stages the user explicitly narrows out, and state what was skipped.

### Stage 0 — Discovery & Reuse Audit
1. **Scan existing codebase & inventory**:
   - Check for an existing `attribution-inventory.yaml` (see `assets/attribution-inventory.yaml`).
   - Run `bun skills/ads-attribution-tracking/scripts/audit-tracking.ts --root <repo-path>` (or pass `--url <https://...>` for a live site) to inventory existing Meta Pixels, `gtag`/GTM containers, PostHog/Amplitude/Mixpanel, cross-subdomain cookies, UTM/click-ID capture, and Stripe metadata.
2. **Probe ad & analytics accounts** (via `tap` if available; see `references/tap-integration.md`):
   - Meta: list active ad accounts, bound Pixel/Dataset IDs, `url_tags`, and recent CAPI/Pixel stats.
   - Google Ads: list active Customer IDs, auto-tagging status, Conversion Actions, and Final URL suffixes.
   - GA4: check linked Google Ads accounts and key events.
3. **Produce a Reuse vs. New Decision Table**:
   - **Reuse** domain-level assets by default: one shared Meta Pixel/Dataset per product domain (shared across ad accounts), one cross-subdomain first-party click-ID/UTM store, one Stripe webhook router.
   - **Create New** only where isolation is required: new ad account asset binding, platform-specific conversion action / offline upload target, or campaign/account-level URL parameter template.

### Stage 1 — Architecture & Responsibility Split
Read `references/attribution-architecture.md` and `references/utm-standard.md`, plus the relevant platform manual in `references/platforms/`.

Split every required action into exactly **three buckets**—never blur them:
1. **Agent-Executable Now** (within current tool/API/repo permissions).
2. **User / Agency Manual Steps** (2FA, Business Portfolio permissions, agency-held ad accounts, billing/domain verification) → format using `assets/manual-steps-template.md` with exact UI menu paths.
3. **Engineering / Codebase Changes** (frontend click-ID capture, cross-subdomain cookie, backend identity binding, Stripe webhook → CAPI/Google upload) → either implement directly (if repo write is in scope) OR generate a self-contained spec using `assets/dev-spec-template.md` so an engineer with **zero ad-attribution background** can implement and self-verify it.

### Stage 2 — Execute Permitted Configuration
- Apply code/config changes or run permitted `tap` / API calls.
- Enforce these non-negotiable data contracts:
  - **Standard 5 UTMs only** (`utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`). Never invent non-standard query params (`utm_id`, `ad_id`, etc.) that break analytics URL-cleaning whitelists.
  - **Meta `utm_source` must be `facebook`** (never `meta`, which GA4 drops out of `Paid Social` into `Paid Other / Unassigned`). Use ID macros (`{{campaign.id}}`, `{{adset.id}}`, `{{ad.id}}`).
  - **Google Ads account-level Final URL Suffix**: `utm_source=google&utm_medium=cpc&utm_campaign={campaignid}&utm_term={keyword}&utm_content={adgroupid}_{creative}` with Auto-tagging ON.
  - **Stripe identity & classification contract**: persist `metadata.member_id` and `metadata.order_id` on Checkout Session, Subscription, and Customer. Classify a payment as a **new conversion** when `amount_paid > 0` AND it is either a one-time payment or the subscription's **first positive-amount invoice** (handles `$0` trial → first paid `subscription_cycle` cleanly; excludes subsequent auto-renewals and `$0` invoices).
  - **Multi-platform isolation**: store click IDs per platform (`meta`, `google`, `tiktok`, `x`) so a later click on one platform does not overwrite another platform's click ID; key server-side dispatch idempotency on `(order_id, platform, event_name)`.
  - **Google Primary conversion uniqueness**: keep exactly **one** Primary conversion action per funnel stage (separate conversion actions do not deduplicate via `order_id`).

### Stage 3 — End-to-End Verification
Never declare setup "done" until verified with deterministic checks:
1. **Payload & Hash Validation**: run `bun skills/ads-attribution-tracking/scripts/verify-capi-payload.ts --input <payload.json> --platform <meta|google|tiktok>` to verify SHA-256 format, `event_id` presence, timestamp freshness, and click-ID format. Note: scripts validate schema/format, not pre-hash normalization correctness or live platform matching—always pair with live test events.
2. **Live Test Event**:
   - Meta: send with `test_event_code` via `tap` (`meta/graph/adsPixel/createEvents`) or `--send-test`, verify browser Pixel + server CAPI deduplicate into 1 event in Events Manager, and check Event Match Quality (EMQ).
   - Google: verify `gclid` survives redirects/OAuth/checkout, check Tag Assistant / network `collect` calls, and validate Enhanced Conversions hashed `user_data` or Offline Click Conversion upload response (`validateOnly: true` first, then live with `partialFailureError` empty).
   - TikTok: send via Events API with `test_event_code` (`event: "Purchase"`) and verify deduplication in TikTok Events Manager (`tap` does not currently include a TikTok site—use TikTok Events API / Ads Manager directly).
3. **Cross-Subdomain Continuity**: verify click on `www.example.com/?fbclid=...` persists through `app.example.com` signup and Stripe checkout return without losing identity.

### Stage 4 — Data Quality Monitoring & Troubleshooting
Read `references/troubleshooting.md` when diagnosing discrepancies or setting up ongoing health checks:
- Run `bun skills/ads-attribution-tracking/scripts/check-conversion-parity.ts --truth <stripe.json> --reported <dispatch_log.json>` to reconcile **Stripe paid orders vs. server-side conversion dispatch logs** (order-level delivery parity: coverage, duplicates, per-order 100x cents bugs, leaked renewals). Keep ad-platform UI attribution totals (click/view modeled) as a separate diagnostic layer rather than expecting 1:1 order equality with all Stripe revenue.
- Diagnose root causes systematically: under-reporting (ad blockers, Safari ITP, missing server fallback, lost click IDs on redirect), over-reporting / duplicates (mismatched `event_id`, firing on page reload, counting renewals or `$0` upgrades), or low EMQ (missing `em`/`ph`/`external_id`/`client_ip_address`/`client_user_agent`/`fbp`/`fbc`).

## Reference Index (Load on Demand)

| When you need to... | Read |
|---|---|
| Design click → signup → Stripe identity stitching & dedup | `references/attribution-architecture.md` |
| Set or audit UTM templates and click-ID persistence | `references/utm-standard.md` |
| Execute Meta / Google / GA4 / PostHog via `growsight/tap` | `references/tap-integration.md` |
| Configure or debug Meta Pixel, CAPI, EMQ, or agency portfolios | `references/platforms/meta-ads.md` |
| Configure or debug Google Tag, Enhanced Conversions, or Offline Import | `references/platforms/google-ads.md` |
| Add or extend TikTok Ads, X Ads, or another paid platform | `references/platforms/tiktok-and-x-ads.md` |
| Investigate missing, duplicated, or mismatched conversions | `references/troubleshooting.md` |

## Bundled Scripts & Templates

- `scripts/audit-tracking.ts` — Static repo & live URL tracker/UTM/cookie/Stripe auditor.
- `scripts/verify-capi-payload.ts` — Deterministic Meta CAPI & Google Enhanced/Offline payload validator (plus optional Meta Test Events sender).
- `scripts/check-conversion-parity.ts` — Stripe-vs-platform conversion reconciliation & duplicate detector.
- `assets/attribution-inventory.yaml` — Canonical per-project tracking inventory for reuse decisions.
- `assets/dev-spec-template.md` — Developer-ready implementation spec template.
- `assets/manual-steps-template.md` — Exact UI checklist template for human/agency steps.
