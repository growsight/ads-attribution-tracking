# Full-Funnel Attribution Architecture

This reference defines the canonical identity model, click-to-Stripe stitching, and server-side conversion feedback loop.

## 1. Core Architectural Principles

1. **One Truth per Metric**: Paid revenue truth lives in **Stripe / backend billing**, never in browser Pixel fires. Ad platforms receive server-side copies of real billing events for algorithm optimization.
2. **Reuse Domain-Level Infrastructure**: One product domain should share **one** Meta Pixel/Dataset, **one** cross-subdomain click-context cookie, and **one** server-side conversion dispatcher across all ad accounts. Never spawn a separate Pixel per ad account.
3. **Device-First Anonymous Spine, User-ID After Auth**: Anonymous browsing is stitched by first-party device ID (`$device_id` / first-party cookie on `.root-domain`); post-signup and Stripe settlement are stitched by canonical `member_id`.
4. **Dual-Path + Deterministic Deduplication**:
   - **Meta / TikTok**: Run browser Pixel **and** server CAPI/Events API together sharing identical `event_id` (`order_<order_id>`).
   - **Google Ads**: Separate conversion actions do **not** deduplicate via `order_id`. Keep **exactly one Primary** conversion action per funnel stage (recommended: Server Offline Click Conversion as Primary Purchase; Web `gtag` / GA4 Purchase as Secondary/Observation) and pass `order_id` for within-action dedup and refund adjustments.
   - **Multi-platform idempotency**: Key server-side dispatch state on **`(order_id, platform, event_name)`** (not `order_id` alone) so sending to Meta never blocks Google or TikTok, and retries isolate per platform.

## 2. End-to-End Identity Flow

```text
Ad Click (fbclid / gclid / gbraid / wbraid / ttclid / twclid + 5 UTMs)
   │
   ▼
Landing Page (www.example.com)
   ├─ First-party cookie on .example.com (90d TTL): UTMs + click IDs + landing_url
   ├─ Browser Pixel / gtag fires PageView (sets _fbp, _fbc, _gcl_aw)
   └─ Product analytics ($device_id shared across .example.com)
   │
   ▼
Signup / Login (app.example.com)
   ├─ Backend persists attribution snapshot on `user_attribution(member_id, first_touch, last_touch, click_ids, ip, ua)`
   ├─ Browser fires CompleteRegistration / sign_up with event_id = "reg_<member_id>"
   └─ Server fires CAPI CompleteRegistration with same event_id = "reg_<member_id>"
   │
   ▼
Stripe Checkout & Settlement
   ├─ Checkout Session created with metadata: { member_id, order_id, conversion_kind }
   ├─ Stripe webhook `checkout.session.completed` / `invoice.paid`
   ├─ Guard: amount_paid > 0 AND (one-time payment OR first positive-amount invoice on subscription_id)
   ├─ Lookup `user_attribution` by `member_id`
   └─ Idempotent server dispatch (keyed by `(order_id, platform, event_name)`):
        ├─ Meta CAPI Purchase (event_id = "order_<order_id>", value = amount/100, fbp/fbc/em/external_id/ip/ua)
        ├─ Google Offline Click Conversion / Enhanced Conversion (order_id, gclid/gbraid/wbraid + hashed email)
        └─ Optional TikTok Events API / X CAPI
```

## 3. Touch Model: First-Touch vs. Last-Paid-Touch

Store **both** on `user_attribution`:
- `first_touch`: immutable first external touch (for organic/SEO/channel ROI).
- `last_paid_touch`: updated whenever a new paid click ID (`fbclid`, `gclid`, `gbraid`, `wbraid`, `ttclid`, `twclid`) arrives within the attribution window.

**Which one to send back to ad platforms?**
- Send the **most recent non-expired click ID** for that specific platform (Meta: `_fbc` up to 7–28d; Google: `gclid`/`gbraid`/`wbraid` up to 90d).
- Even if a user has **no** click ID (e.g., view-through or cross-device conversion), still send Meta CAPI with hashed `em` + `external_id` + `_fbp` + `client_ip_address` + `client_user_agent` so Meta can match view-through / cross-device conversions.

## 4. Stripe Revenue Classification Rules

> **Free-trial → first paid invoice gotcha**: When a `$0` trial converts to paid, Stripe often sets `invoice.paid` `billing_reason = "subscription_cycle"` rather than `"subscription_create"`. Classify a subscription invoice as a **new conversion** when `amount_paid > 0` AND **no prior paid invoice (`amount_paid > 0`) exists for that `subscription_id`**. Subsequent positive-amount `subscription_cycle` invoices are auto-renewals.

| Stripe Event | Condition | Fire New-Conversion `Purchase`? | Notes |
|---|---|---|---|
| `checkout.session.completed` | `mode = payment`, `payment_status = paid`, `amount_total > 0` | **Yes** | One-time purchase / credit pack. |
| `invoice.paid` | `amount_paid > 0` AND first positive-amount invoice on `subscription_id` (covers both `subscription_create` and `$0` trial → first paid `subscription_cycle`) | **Yes** | First paid subscription conversion. |
| `invoice.paid` | `billing_reason = subscription_cycle` AND prior positive-amount invoice already exists | **No** (for acquisition) | Auto-renewal. Send only to a separate `Renewal` / LTV event if bidding on LTV. |
| `invoice.paid` | `amount_paid = 0` | **No** | Free trial start or $0 coupon; fire `StartTrial` instead of `Purchase`. |
| `charge.refunded` | Full/partial refund | **Adjust** (Google `ConversionAdjustment` RETRACTION/RESTATEMENT) | Keeps ROAS accurate on value-based bidding. |

## 5. Multi-Subdomain & OAuth Redirect Pitfalls

- **Cookie Scope**: Cookies set on `www.example.com` without `Domain=.example.com` vanish on `app.example.com`. Always set explicit root `Domain=.example.com`.
- **OAuth Redirects (Google / GitHub Sign-in)**: Redirecting to `accounts.google.com` drops URL query params. Always capture UTMs and click IDs on the **first landing page** before any OAuth redirect, never only on `/signup/callback`.
- **Safari ITP (7-day JS cookie cap)**: JavaScript `document.cookie` cookies expire in 7 days on Safari/WebKit. Mitigate by:
  1. Setting attribution cookies via an HTTP `Set-Cookie` response from a **first-party edge proxy / backend** on the same root domain (extends persistence), and
  2. Persisting click IDs into your database immediately at signup (immune to browser cookie expiry before later Stripe checkout).
- **Currency Units**: Stripe amounts are in **minor units** (cents: `3500`). Meta CAPI and Google Ads expect **major units** (`35.00`). Always divide by `100` (respecting zero-decimal currencies like `JPY`/`KRW`).
