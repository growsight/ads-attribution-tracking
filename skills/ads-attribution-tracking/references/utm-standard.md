# Cross-Platform UTM & Click-ID Standard

A single broken UTM convention breaks campaign-level CAC/ROAS joins across GA4, PostHog/Amplitude, and ad platform spend tables. Enforce these rules across every ad account.

## 1. Non-Negotiable Rules

1. **Use ONLY the standard 5 UTM parameters**: `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`.
   - **Never add custom params** (`utm_id`, `ad_id`, `adgroup_id`, `placement`, `fb_campaign`). Many analytics URL-cleaning whitelists strip only the standard 5 UTMs—extra params fragment page-level aggregation and are dropped by cross-subdomain attribution cookies.
2. **Join on Platform IDs, not mutable names**:
   - Campaign/ad names get renamed, duplicated across accounts (e.g. `KOL - US`), URL-encoded inconsistently (`EN+-+US`), or truncated at 100 chars.
   - Always put the **numeric ID macro** in `utm_campaign` / `utm_content`.
   - If human readability in third-party dashboards is mandatory, use `<short_slug>_<id>` (≤ 50 chars) so parsers can reliably extract the trailing ID.
3. **Never change live Meta ads in bulk**:
   - Editing `url_tags` on active Meta ads triggers ad re-review and can reset the learning phase.
   - Policy: **apply standard UTMs to all new ads immediately; migrate live ads in small batches or on creative refresh**.

## 2. Canonical Templates by Platform

### Meta Ads (Ad-Level `URL Parameters`)

```text
utm_source=facebook&utm_medium=paid_social&utm_campaign={{campaign.id}}&utm_term={{adset.id}}&utm_content={{ad.id}}
```

- **Why `utm_source=facebook` and NOT `meta`?**
  GA4's Default Channel Groupings classify `facebook` / `instagram` / `fb` / `ig` as `Paid Social`, whereas `meta` is **not** in GA4's official Social source list—traffic tagged `utm_source=meta` falls out of `Paid Social` into `Paid Other` or `Unassigned`.
- **Fallback if readable names are demanded**:
  `utm_source=facebook&utm_medium=paid_social&utm_campaign={{campaign.name}}_{{campaign.id}}&utm_term={{adset.id}}&utm_content={{ad.id}}`
- **Dynamic macro warning**: Meta's `{{campaign.name}}` freezes to the name at **ad publish time** (it does NOT update if you rename the campaign later). IDs never change.

### Google Ads (Account-Level `Final URL suffix`)

```text
utm_source=google&utm_medium=cpc&utm_campaign={campaignid}&utm_term={keyword}&utm_content={adgroupid}_{creative}
```

- **Auto-tagging MUST be ON** (`gclid` / `gbraid` / `wbraid` auto-appended).
- Works across Search, PMax, and Demand Gen (empty `{keyword}` or `{creative}` on PMax resolves cleanly without breaking URLs).
- Never hand-type `utm_campaign` values like `pmax_new` or `search_us`—they cannot auto-join against `google_ads_campaign_daily.campaign_id`.

### TikTok Ads (Ad-Level URL Parameters)

```text
utm_source=tiktok&utm_medium=paid_social&utm_campaign=__CAMPAIGN_ID__&utm_term=__AID__&utm_content=__CID__
```

### X (Twitter) Ads (Ad-Level Website Card / Tracking URL)

```text
utm_source=twitter&utm_medium=paid_social&utm_campaign={{campaign_id}}&utm_term={{line_item_id}}&utm_content={{creative_id}}
```

*(Use `utm_source=twitter` rather than `x` for GA4 Default Channel Grouping compatibility with `Paid Social`.)*

## 3. Click ID Preservation Matrix

| Platform | Query Parameter | Cookie / Derived Format | Case-Sensitive? | Typical Window |
|---|---|---|---|---|
| Meta | `fbclid` | `_fbc` = `fb.1.<creation_time_ms>.<fbclid>`; `_fbp` = `fb.1.<ms>.<rand>` | **Yes** (never lowercase `fbclid`!) | 7d click / 1d view (28d reporting) |
| Google | `gclid`, `gbraid`, `wbraid` | `_gcl_aw`, `_gcl_gb`, `_gcl_wb` | **Yes** | 30d default (up to 90d) |
| TikTok | `ttclid` | `_ttp` cookie + `ttclid` | **Yes** | 7d click / 1d view |
| X (Twitter) | `twclid` | `twclid` | **Yes** | 30d click |

## 4. Quick Audit Checks

When auditing an existing site or ad account:
1. Check if landing redirects (`http → https`, `apex → www`, locale `/ → /en/`) strip query strings (`fbclid`, `gclid`, `utm_*`).
2. Check if SPA routers or analytics plugins normalize/strip query parameters before `captureAttributionContext()` runs.
3. Measure **UTM Match Rate**: percentage of paid landing sessions whose `utm_campaign` joins to an active `campaign_id` in the ad account. Target: **≥ 95%**.
