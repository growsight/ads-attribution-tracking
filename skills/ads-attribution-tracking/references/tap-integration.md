# Using `growsight/tap` for Credential-Isolated Execution

[`growsight/tap`](https://github.com/growsight/tap) is the preferred execution engine for **Meta Graph (`meta/graph`)**, **Google Ads (`google/ads`)**, **GA4 (`google/analytics`)**, and **PostHog (`posthog`)**. Credentials stay in `tap.config.ts`—the agent never reads raw tokens, app secrets, or service account keys—and every write operation is surfaced in `$tap.effects`.

> **Supported scope**: `tap` does **not** currently include `tiktok` or `x` sites. For TikTok Ads and X Ads, use their official REST APIs / Ads Manager directly—never invent `tap` op paths for unsupported platforms.

## 1. Preflight & Read-Only Audit Project

```sh
command -v tap && tap project.list "{}"
```

Inspect a project's mounted sites, `readOnly` flag, and pins:

```sh
tap project.get "{ project: '<org/project>' }"
```

For audits, prefer a `readOnly: true` project in `~/.tap/tap.config.ts` so upstream writes are rejected by `tap` itself. Always verify `tap project.check "{ project: '<org/project>', probe: true }"` before opening a REPL session.

## 2. Core Operations Map

| Platform | Operation Path | Effect | Key Params / Notes |
|---|---|---|---|
| **Meta Graph** | `meta/graph/adAccount/get` | `r` | `adAccountId`, `fields` (status, currency, timezone, `owner_business`, `attribution_spec`). |
| **Meta Graph** | `meta/graph/adAccount/getAdspixels` | `r` | `adAccountId`, `fields` — list Pixels bound to an ad account (reuse check). |
| **Meta Graph** | `meta/graph/adAccount/getAds` | `r` | `adAccountId`, `fields: ['id','name','effective_status','campaign_id','adset_id','creative']` (**do NOT pass nested `creative{url_tags}`** — `tap` rejects nested field syntax with `INVALID_PARAMS`). |
| **Meta Graph** | `meta/graph/adAccount/getAdcreatives` | `r` | `adAccountId`, `fields: ['id','url_tags','object_story_spec','asset_feed_spec','link_url']` — join to `getAds` via `creative.id`. |
| **Meta Graph** | `meta/graph/adAccount/getInsights` | `r` | `adAccountId`, `level`, `date_preset`, `action_attribution_windows`. |
| **Meta Graph** | `meta/graph/adsPixel/get` | `r` | `id` (Pixel ID), `fields`. |
| **Meta Graph** | `meta/graph/adsPixel/getStats` | `r` | `id`, `aggregation` (`event`/`event_source`/`match_keys`/`had_pii`), `start_time`. |
| **Meta Graph** | `meta/graph/adsPixel/getSharedAccounts` | `r` | `id`, `business` (required: `owner_business.id`), `fields`. |
| **Meta Graph** | `meta/graph/adsPixel/createSharedAccounts` | `w` | Share an existing Pixel to a new ad account (requires admin permission). |
| **Meta Graph** | `meta/graph/adsPixel/createEvents` | `w` | `pixelId`, `data`, optional `test_event_code` — send Meta CAPI events. |
| **Google Ads** | `google/ads/customers/googleAdsSearch` | `r` | `customerId` (required when unpinned or multi-pinned), `query` (GAQL), `pageToken`. |
| **Google Ads** | `google/ads/customers/conversionActionsMutate` | `w` | Create or update Conversion Actions. |
| **Google Ads** | `google/ads/customers/uploadClickConversions` | `w` | Upload Offline Click Conversions (`validateOnly: true` for dry-run, `partialFailure: true` for live). |
| **Google Ads** | `google/ads/customers/uploadConversionAdjustments` | `w` | Submit Enhanced Conversions for Web adjustments or refund retractions. |
| **GA4** | `google/analytics/admin/propertiesGoogleAdsLinksList` | `r` | `property` — check linked Google Ads accounts. |
| **GA4** | `google/analytics/data/runReport` | `r` | `property`, `dateRanges`, `dimensions`, `metrics` — check `Paid Social` vs `Paid Other` channel grouping. |

Always inspect exact param types before calling an unfamiliar op:

```sh
tap peek meta/graph/adsPixel/createEvents
tap peek google/ads/customers/uploadClickConversions
```

## 3. Ready-to-Run REPL Recipes

### Recipe A — Audit All Meta Ad Accounts, Pixels & UTM Tags (Read-Only, Paginated)

```sh
tap repl.create "{ project: '<org/project>', purpose: 'audit meta pixels and utm tags' }"
tap repl.exec --id <session_id> --code - <<'JS'
const page = { paginate: { maxPages: 10 } }
const accounts = tap.pins['meta/graph']?.adAccountId ?? ['<AD_ACCOUNT_ID>']
const summary = []
for (const adAccountId of accounts) {
  const pixels = await call('meta/graph/adAccount/getAdspixels', {
    adAccountId,
    fields: ['id', 'name', 'last_fired_time', 'is_unavailable', 'owner_business']
  })
  const ads = await call('meta/graph/adAccount/getAds', {
    adAccountId,
    fields: ['id', 'name', 'effective_status', 'campaign_id', 'creative'],
    effective_status: ['ACTIVE'],
    limit: 200
  }, page)
  const creatives = await call('meta/graph/adAccount/getAdcreatives', {
    adAccountId,
    fields: ['id', 'url_tags', 'link_url'],
    limit: 100
  }, page)
  const byCreative = new Map((creatives.items ?? []).map(c => [c.id, c]))
  const activeAds = (ads.items ?? []).map(a => ({
    id: a.id,
    campaign_id: a.campaign_id,
    url_tags: byCreative.get(a.creative?.id)?.url_tags ?? null
  }))
  summary.push({ adAccountId, pixels: pixels.data, activeAdsCount: activeAds.length, truncated: ads.truncated || creatives.truncated })
}
summary
JS
```

### Recipe B — Send a Meta CAPI Test Event via `tap`

```sh
tap repl.exec --id <session_id> --code - <<'JS'
const res = await call('meta/graph/adsPixel/createEvents', {
  pixelId: '<PIXEL_ID>',
  test_event_code: '<TEST_EVENT_CODE>',
  data: [{
    event_name: 'Purchase',
    event_time: Math.floor(Date.now() / 1000),
    action_source: 'website',
    event_id: 'order_test_dedup_001',
    event_source_url: 'https://example.com/checkout/success',
    user_data: {
      em: ['<sha256_lowercase_trimmed_email>'],
      external_id: ['<sha256_member_id>'],
      client_ip_address: '203.0.113.10',
      client_user_agent: 'Mozilla/5.0'
    },
    custom_data: { currency: 'USD', value: 35.0 }
  }]
})
res
JS
```

### Recipe C — Audit Google Ads Auto-Tagging, Conversion Actions & URL Suffixes (Read-Only)

```sh
tap repl.exec --id <session_id> --code - <<'JS'
const customerIds = tap.pins['google/ads']?.customerId ?? ['<CUSTOMER_ID>']
const out = []
for (const customerId of customerIds) {
  const acct = await call('google/ads/customers/googleAdsSearch', {
    customerId,
    query: `SELECT customer.id, customer.descriptive_name, customer.auto_tagging_enabled,
                   customer.final_url_suffix, customer.tracking_url_template
            FROM customer`
  })
  const actions = await call('google/ads/customers/googleAdsSearch', {
    customerId,
    query: `SELECT conversion_action.id, conversion_action.name, conversion_action.type,
                   conversion_action.status, conversion_action.primary_for_goal,
                   conversion_action.click_through_lookback_window_days, conversion_action.owner_customer
            FROM conversion_action
            WHERE conversion_action.status = 'ENABLED'`
  })
  out.push({ customerId, acct: acct.results, actions: actions.results })
}
out
JS
```

## 4. Safety Rules in `tap`

- Check `$tap.effects` after every `repl.exec`. Never retry an `unknown` write effect before reading remote state to confirm whether it landed.
- Always call `tap repl.close "{ id: '<session_id>' }"` when finished.
- If `tap` is not installed or a site is not configured, fall back seamlessly to official MCPs, direct REST APIs, or the bundled offline verification scripts + manual checklist.
