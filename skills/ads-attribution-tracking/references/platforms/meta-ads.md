# Meta Ads Attribution & Conversions API (CAPI) Manual

## 1. Attribution Mechanics & Windows

- **Default Ad Set Attribution Setting**: `7-day click / 1-day view` (configurable to `1-day click`, `7-day click`, `1-day view`).
- **Reporting Stabilization**: Meta Insights refresh every ~15 minutes and stabilize up to **28 days** after reporting (use a 7-day daily lookback + 28-day weekly lookback when reconciling).
- **Platform Self-Attribution vs. Internal Truth**: Meta counts `7d click + 1d view` conversions on its own surface; do **not** sum Meta-reported conversions with Google-reported conversions (they overlap on multi-touch journeys). Use Stripe / backend orders as total truth and Meta Insights for Meta campaign optimization & channel diagnostics.

## 2. Architecture: Reuse One Shared Pixel / Dataset per Product Domain

- Create **one** Dataset (Pixel) per product domain and share it across all ad accounts targeting that domain (e.g., English, Non-English, KOL, Social accounts).
- **Agency-Owned Accounts Gotcha**: If ad accounts are owned by an agency (e.g., Bluefocus, HK luckstar) and only shared to your Business Portfolio, you cannot re-share them to a third portfolio ("Assign partner" is disabled). You *can* assign your own System User (`View performance` / `Manage`) or bind your shared Dataset inside Business Settings—otherwise coordinate with the agency admin.

## 3. Dual-Path Tracking & Deduplication (Pixel + CAPI)

Run both Browser Pixel (`fbq`) and Server CAPI (`POST /v26.0/{pixel_id}/events` or `tap` `meta/graph/adsPixel/createEvents`) for key funnel events (`PageView`, `ViewContent`, `CompleteRegistration`, `InitiateCheckout`, `Purchase`).

### Deduplication Contract
Meta deduplicates a browser + server pair **only when BOTH match within 48 hours**:
1. **`event_name`** matches identically (e.g. `"Purchase"`).
2. **`event_id`** matches identically:
   - Browser: `fbq('track', 'Purchase', { value: 35.0, currency: 'USD' }, { eventID: 'order_12345' });`
   - Server CAPI: `{ "event_name": "Purchase", "event_id": "order_12345", ... }`

**Common deduplication failures:**
- Generating a random UUID on the browser and a different UUID on the backend → **2x inflated Purchase count**.
- Firing browser `Purchase` on `/payment/success` page reload without guarding by `order_id`.
- Passing `event_id` inside `custom_data` instead of top-level `event_id` (server) or 4th argument `{ eventID }` (browser).

## 4. Event Match Quality (EMQ) Optimization

Target **EMQ ≥ 7.0 / 10** for `Purchase` and `CompleteRegistration`. Include as many of these `user_data` fields as legally/technically available:

| Field | Hashing Required? | Format & Rules | Impact |
|---|---|---|---|
| `em` | **Yes (SHA-256)** | Trim whitespace, lowercase, SHA-256 hex array (`["..."]`) | Very High |
| `ph` | **Yes (SHA-256)** | Digits only with country code (E.164 without `+`, e.g., `14155550199`), SHA-256 hex array | High |
| `external_id` | **Yes (SHA-256)** | Canonical `member_id` as string, trimmed, SHA-256 hex array | High |
| `fbc` | **No** | Exact `_fbc` cookie or `fb.1.<unix_ms>.<fbclid>` (**preserve `fbclid` case**) | Very High |
| `fbp` | **No** | Exact `_fbp` cookie (`fb.1.<unix_ms>.<random>`) | High |
| `client_ip_address` | **No** | Real end-user IP (IPv4/IPv6; never server/proxy IP) | Medium-High |
| `client_user_agent` | **No** | Exact browser `User-Agent` header | Medium-High |
| `country` / `ct` / `st` / `zp` | **Yes (SHA-256)** | Lowercase 2-letter ISO country (`us`), city/state/zip without punctuation | Medium |

## 5. Server-Side CAPI Payload Template (Stripe Webhook → Meta)

```json
{
  "data": [
    {
      "event_name": "Purchase",
      "event_time": 1735459200,
      "action_source": "website",
      "event_id": "order_ord_987654",
      "event_source_url": "https://app.example.com/pricing",
      "user_data": {
        "em": ["<sha256(email.trim().toLowerCase())>"],
        "external_id": ["<sha256(String(member_id))>"],
        "client_ip_address": "203.0.113.10",
        "client_user_agent": "Mozilla/5.0 ...",
        "fbp": "fb.1.1735400000000.1234567890",
        "fbc": "fb.1.1735400000000.IwAR2xYz..."
      },
      "custom_data": {
        "currency": "USD",
        "value": 35.0,
        "order_id": "ord_987654"
      }
    }
  ]
}
```

**Critical constraints:**
- `event_time` must be Unix **seconds** (10 digits, NOT milliseconds) and within the past **7 days** (Meta rejects events older than 7 days or in the future).
- `value` must be a **number in major currency units** (`35.0`, NOT Stripe's `3500` cents).
- Send within minutes of Stripe settlement; delays > 24h degrade bidding optimization.

## 6. Verification Checklist

1. Run `bun skills/ads-attribution-tracking/scripts/verify-capi-payload.ts --input <sample.json> --platform meta`.
2. Send a test event with `test_event_code` (via `tap` `meta/graph/adsPixel/createEvents` or script `--send-test`).
3. Confirm in Events Manager → **Test Events**:
   - Event arrives with status **Processed**.
   - If browser Pixel also fired with the same `event_id`, confirm status shows **Deduplicated**.
   - Confirm `fbp`, `fbc`, `em`, `external_id`, `client_ip_address`, `client_user_agent` all appear matched.
