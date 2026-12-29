# Extending to TikTok Ads, X (Twitter) Ads & Additional Platforms

Every paid platform plugs into the **same first-party identity spine and Stripe webhook dispatcher** (`references/attribution-architecture.md`). Never build a separate tracking architecture per platform—only add the platform's click ID, UTM macro, and server-side adapter.

## 1. Platform Adapter Contract (For Any New Paid Channel)

When onboarding any new ad platform, fill in these 6 slots:

| Slot | What to Define |
|---|---|
| **Click ID** | Query param captured on landing + cookie name (e.g., `ttclid`/`_ttp`, `twclid`, `li_fat_id`, `rdt_cid`). |
| **UTM Template** | Standard 5 UTMs only, using the platform's campaign/ad ID macros. |
| **Browser Tag** | Pixel script + standard event names (`CompleteRegistration`, `Purchase` / `CompletePayment`). |
| **Server API** | Endpoint, auth header/token, and required timestamp/currency format. |
| **Dedup Key** | Exact field name matching browser + server (`event_id` = `order_<order_id>`). |
| **Verification** | Platform test event code or dry-run endpoint + Events Manager live log check. |

---

## 2. TikTok Ads (Pixel + Events API)

> Note: `growsight/tap` does not currently include a TikTok site—use TikTok Events API (`v1.3`) and TikTok Ads Manager directly.

- **Click ID & Cookie**: Capture `ttclid` from URL query (case-sensitive). Enable First-Party Cookies in TikTok Events Manager so TikTok Pixel writes `_ttp`, and read `_ttp` on signup/checkout to persist in `user_attribution`.
- **UTM Template**:
  ```text
  utm_source=tiktok&utm_medium=paid_social&utm_campaign=__CAMPAIGN_ID__&utm_term=__AID__&utm_content=__CID__
  ```
  *(Under Smart+ campaigns, `__CID__` may resolve to an individual creative asset ID—verify joinability against your campaign report on the first real click.)*
- **Standard Event Names**: Use `CompleteRegistration` and **`Purchase`** (modern TikTok Events API v1.3 standard; `CompletePayment` is legacy).
- **Deduplication**: Browser `ttq.track('Purchase', { value: 35, currency: 'USD', content_type: 'product' }, { event_id: 'order_<order_id>' })` and Events API (`POST https://business-api.tiktok.com/open_api/v1.3/event/track/`, `Access-Token` header) must match on **`event_source_id` + `event` + `event_id`**. TikTok deduplicates within 48 hours (merging fields within 5 minutes).
- **Hashing Gotcha (Phone E.164)**:
  - `email`: trim, lowercase, SHA-256 hex.
  - `phone`: **E.164 WITH leading `+`** (e.g., `+14155550199`) before SHA-256 — **different from Meta** (which strips `+`). Do NOT reuse Meta's digits-only phone hash helper for TikTok!
- **Server Payload Core**:
  - `event_source`: `"web"`
  - `event_source_id`: `<TIKTOK_PIXEL_ID>`
  - `test_event_code`: `"<TEST_CODE>"` (verification only; omit in prod)
  - `data[]`: `event` (`"Purchase"` or `"CompleteRegistration"`), `event_time` (Unix seconds integer), `event_id`, `user` (`ttclid`, `ttp`, `email` SHA-256, `phone` SHA-256, `external_id` SHA-256, `ip`, `user_agent`), `page` (`url`), `properties` (`currency`, `value` in major units, `content_type: "product"`).
- **Attribution Window**: Inspect the account's Attribution Manager setting (commonly 7d click / 1d view, but configurable).
- **Validation**: Run `bun skills/ads-attribution-tracking/scripts/verify-capi-payload.ts --input <sample.json> --platform tiktok`.

---

## 3. X (Twitter) Ads (Pixel + Conversions API)

- **Click ID**: Capture `twclid` from URL query (case-sensitive) and persist in `user_attribution`.
- **UTM Template**:
  ```text
  utm_source=twitter&utm_medium=paid_social&utm_campaign={{campaign_id}}&utm_term={{line_item_id}}&utm_content={{creative_id}}
  ```
- **Deduplication**: Send identical `conversion_id` (`order_<order_id>`) in browser `twq('event', 'tw-<pixel_id>-<event_id>', { value, currency, conversion_id })` and Conversions API (`POST https://ads-api.x.com/12/measurement/conversions/{pixel_id}`).
- **Server Payload Core**:
  - `conversions[]`: `conversion_time` (ISO-8601 UTC), `event_id` (the X event ID from Events Manager), `conversion_id` (canonical `order_<order_id>`), `identifiers` (`twclid`, `hashed_email` SHA-256 lowercase trimmed), `value` (string/number major units), `currency` (`"USD"`).
- **Attribution Window**: Configurable post-click (default 30d) and post-view (default 1d).

---

## 4. Onboarding Checklist for a New Platform

1. Add the platform's click ID key to `CLICK_KEYS` in the landing capture helper (`assets/dev-spec-template.md` Step A).
2. Add a dispatcher adapter in the Stripe webhook worker (reusing the exact same `order_id` idempotency guard and new-conversion filter).
3. Record the Pixel ID, ad account IDs, and test verification status in `attribution-inventory.yaml`.
4. Run a test conversion and verify deduplication in the platform's Events Manager before launching paid spend.
