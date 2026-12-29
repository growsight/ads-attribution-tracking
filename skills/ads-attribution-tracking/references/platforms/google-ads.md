# Google Ads Attribution, Enhanced Conversions & Offline Import Manual

## 1. Attribution Mechanics & Windows

- **Default Model**: Data-Driven Attribution (DDA) across Search, Shopping, PMax, Demand Gen, and YouTube.
- **Click-Through Window**: 30 days default (configurable 1–90 days; SaaS products with free trials often use 30–90 days).
- **View-Through Window**: 1 day default (Display/YouTube/Demand Gen).
- **Reporting Latency**: Last-click metrics update hourly; non-last-click DDA conversions and invalid-click adjustments settle over 1–14 days (up to 30 days).
- **Click Identifiers**:
  - `gclid`: standard web click identifier (auto-tagging).
  - `gbraid` / `wbraid`: iOS privacy-preserving click identifiers (cannot be joined 1:1 via `click_view`, but **are** accepted in Offline Click Conversion uploads and Enhanced Conversions).

## 2. Recommended Architecture (SaaS / Stripe Products)

Combine **two complementary layers**:

1. **Web Layer (Google Tag `gtag.js` / GTM + Auto-Tagging + Enhanced Conversions for Web)**
   - Captures `gclid`/`gbraid`/`wbraid` in first-party `_gcl_*` cookies and sends fast browser conversion signals (`sign_up`, `purchase`) with `transaction_id` = `order_id` and SHA-256 hashed `user_data` (email/phone).
   - Enable **Conversion Linker** tag in GTM on all pages (with cross-domain linking if checkout/app spans separate root domains).
2. **Server Layer (Offline Click Conversion Import / Enhanced Conversions for Leads via Google Ads API)**
   - Triggered from **Stripe webhook** (`checkout.session.completed` / `invoice.paid` where `amount_paid > 0` and not auto-renewal).
   - Uploads `gclid` (or `gbraid` / `wbraid`) + `conversion_date_time` + `conversion_value` + `currency_code` + `order_id` + hashed `user_identifiers` (`hashed_email`, `hashed_phone_number`).
   - **Why both?** Web `gtag` cannot reliably capture delayed trial-to-paid Stripe webhooks or users with ad blockers; Offline Import gives Google Ads exact Stripe revenue even days after signup.

**Important**: Avoid double-counting by either:
- Using **one** Primary conversion action for `Purchase` fed strictly by Server Offline Import (recommended for Stripe SaaS), while keeping Web `purchase` as Secondary / Observation; OR
- Using the exact same `order_id` (`transaction_id`) on Web `gtag` and uploading server-side **Conversion Adjustments** (`uploadConversionAdjustments`) for value corrections/refunds.

## 3. Account-Level Tracking Setup

1. **Auto-tagging**: **ON** (`Admin → Account settings → Auto-tagging`).
2. **Account-level Final URL Suffix**:
   ```text
   utm_source=google&utm_medium=cpc&utm_campaign={campaignid}&utm_term={keyword}&utm_content={adgroupid}_{creative}
   ```
3. **API Access (Post-2026-09-09)**:
   - Google Ads API no longer requires a legacy developer token or MCC for direct account access; access level is tied to the Google Cloud project (`Explorer` / `Basic`).
   - Add the dedicated Service Account directly under `Admin → Access and security → Users` as **Read only** (auditing/reporting) or **Standard** (conversion mutations / offline uploads).

## 4. Payload Templates

### A. Web `gtag` Purchase + Enhanced Conversions

```js
// Set user_data BEFORE firing conversion event
gtag('set', 'user_data', {
  sha256_email_address: '<sha256(normalized_email)>'
});

gtag('event', 'conversion', {
  send_to: 'AW-XXXXXXXXXX/YYYYYYYYYYYYYYYY',
  value: 35.0,
  currency: 'USD',
  transaction_id: 'ord_987654'
});
```

**Google Email Normalization Gotcha (Gmail/Googlemail):**
Before SHA-256 hashing for Google Enhanced Conversions:
1. Trim whitespace and lowercase.
2. If the domain is `gmail.com` or `googlemail.com`, **remove all dots (`.`) before `@`** (e.g., `j.doe@gmail.com` → `jdoe@gmail.com`).

### B. Server Offline Click Conversion Payload (`google/ads/customers/uploadClickConversions`)

```json
{
  "customerId": "1234567890",
  "partialFailure": true,
  "conversions": [
    {
      "gclid": "Cj0KCQ...",
      "conversionAction": "customers/1234567890/conversionActions/123456789",
      "conversionDateTime": "2026-12-29 14:30:00+08:00",
      "conversionValue": 35.0,
      "currencyCode": "USD",
      "orderId": "ord_987654",
      "consent": {
        "adUserData": "GRANTED",
        "adPersonalization": "GRANTED"
      },
      "userIdentifiers": [
        { "hashedEmail": "<sha256(google_normalized_email)>" }
      ]
    }
  ]
}
```

**Critical constraints:**
- `conversionDateTime` must follow exact format `yyyy-mm-dd hh:mm:ss+|-hh:mm` (explicit timezone offset required) and must be **after** the click time.
- Wait at least **6 hours** after the click before uploading `gclid` conversions (uploading immediately after click often returns `CLICK_NOT_FOUND` or `TOO_RECENT_CLICK`; use a delayed queue or retry on transient errors).
- Always set `partialFailure: true` so one invalid row does not reject the entire batch, and inspect `partialFailureError` in the response.
- Never send both `gclid` and `gbraid`/`wbraid` in the same conversion object—supply only the one captured.

## 5. Verification Checklist

1. Run `bun skills/ads-attribution-tracking/scripts/verify-capi-payload.ts --input <sample.json> --platform google`.
2. Verify via `tap` (`google/ads/customers/googleAdsSearch`): `auto_tagging_enabled = true`, `final_url_suffix` contains `{campaignid}`, and exactly one Primary conversion action per funnel stage (no duplicate primary Purchase actions).
3. Test click landing on `https://<www>/?gclid=TestGclid123` → confirm `gclid` survives redirects and is stored on the user's DB record before Stripe checkout.
4. Upload a test conversion (or inspect `validateOnly: true` response) and confirm `partialFailureError` is empty.
