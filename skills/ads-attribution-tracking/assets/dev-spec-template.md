# Engineering Spec: Paid Ad Attribution & Server-Side Conversion Tracking

> Written for engineers with **no prior ad-attribution background**. Implement sections in order; every field, normalization rule, and acceptance test is self-contained.

## 1. Objective & Scope

- **Product / Domains**: `<www.example.com>` → `<app.example.com>` → Stripe Checkout
- **Target Platforms**: `<Meta Ads (Pixel + CAPI) / Google Ads (gtag + Enhanced Conversions / Offline Import) / ...>`
- **Source of Truth for Paid Revenue**: Server-side Stripe webhook (`checkout.session.completed` / `invoice.paid`) — **never** trust a browser thank-you page alone.
- **What Counts as a New Conversion**: `<e.g. first paid subscription + one-time credit packs; EXCLUDE automatic subscription_renewal and $0 upgrades>`.

## 2. Data Model & Field Definitions

### 2.1 Click Context Captured on Landing (Browser → First-Party Cookie & DB)

Capture on first landing on any subdomain and persist in a first-party cookie (`Domain=.<root-domain>; Max-Age=7776000; SameSite=Lax; Secure`) + save onto the user's `user_attribution` row upon signup/login:

| Field | Source | Example | Retention / Notes |
|---|---|---|---|
| `utm_source` | URL query | `facebook`, `google` | Standard 5 UTMs only. |
| `utm_medium` | URL query | `paid_social`, `cpc` | |
| `utm_campaign` | URL query | `120213456789` | Platform campaign ID. |
| `utm_term` | URL query | `120213456790` | Ad set ID / keyword. |
| `utm_content` | URL query | `120213456791` | Ad ID / creative. |
| `fbclid` | URL query | `IwAR...` | Preserve exact case! Used to build `_fbc`. |
| `fbp` | Cookie `_fbp` | `fb.1.1700000000.123456` | Set by Meta Pixel; read before sending CAPI. |
| `fbc` | Cookie `_fbc` or synthesized | `fb.1.<unix_ms>.<fbclid>` | **Do not lowercase `fbclid`**. |
| `gclid` | URL query | `Cj0KCQ...` | Google Ads click ID (Web). |
| `gbraid` / `wbraid` | URL query | `0AAAA...` | Google Ads iOS privacy-preserving click IDs. |
| `landing_url` | `window.location.href` | `https://...` | Required as `event_source_url` in Meta CAPI. |
| `client_user_agent` | Request header | `Mozilla/5.0 ...` | Capture on signup/checkout request (do not hash). |
| `client_ip_address` | Request header | `203.0.113.10` | Capture real client IP (do not hash). |

### 2.2 Canonical Deduplication Key (`event_id` / `order_id`)

- **Signup (`CompleteRegistration` / `sign_up`)**: `reg_<member_id>`
- **Paid Purchase (`Purchase` / `purchase`)**: `order_<canonical_order_id>` (e.g., internal `order_id` or Stripe `payment_intent` / `invoice.id`).
- **Rule**: Browser Pixel/gtag and Server CAPI/Offline Import **must send the exact same string** so platforms deduplicate instead of double-counting.

## 3. Implementation Steps & Reference Code

### Step A — Frontend: Persist Click Context Per Platform Across Subdomains

Merge into `attr_ctx` **without overwriting** `first_touch` or other platforms' click IDs (e.g., clicking a Meta ad after a TikTok ad must preserve both `fbclid` and `ttclid`):

```ts
// Run once on every page load (both www and app subdomains)
const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const;
const PLATFORM_CLICK_KEYS = {
  meta: ["fbclid"],
  google: ["gclid", "gbraid", "wbraid"],
  tiktok: ["ttclid"],
  x: ["twclid"],
} as const;

export function captureAttributionContext(rootDomain: string) {
  const params = new URLSearchParams(window.location.search);
  const existing = readJsonCookie("attr_ctx") ?? { first_touch: null, last_paid_touch: null, click_ids: {} };
  const now = Date.now();

  const utms: Record<string, string> = {};
  for (const k of UTM_KEYS) {
    const v = params.get(k);
    if (v) utms[k] = v;
  }

  let hasPaidClick = false;
  for (const [platform, keys] of Object.entries(PLATFORM_CLICK_KEYS)) {
    for (const k of keys) {
      const v = params.get(k);
      if (v) {
        hasPaidClick = true;
        existing.click_ids[platform] = { ...(existing.click_ids[platform] ?? {}), [k]: v, captured_at: now };
      }
    }
  }

  const fbclid = params.get("fbclid");
  if (fbclid && !getCookie("_fbc")) {
    const fbc = `fb.1.${now}.${fbclid}`; // Preserve exact fbclid case
    document.cookie = `_fbc=${encodeURIComponent(fbc)}; Domain=.${rootDomain}; Path=/; Max-Age=7776000; SameSite=Lax; Secure`;
  }

  if (Object.keys(utms).length === 0 && !hasPaidClick) return;
  const touch = { ...utms, landing_url: window.location.href, captured_at: now };
  if (!existing.first_touch) existing.first_touch = touch;
  if (hasPaidClick || Object.keys(utms).length > 0) existing.last_paid_touch = touch;

  document.cookie = `attr_ctx=${encodeURIComponent(JSON.stringify(existing))}; Domain=.${rootDomain}; Path=/; Max-Age=7776000; SameSite=Lax; Secure`;
}

function getCookie(name: string): string | undefined {
  return document.cookie.split("; ").find((r) => r.startsWith(`${name}=`))?.split("=")[1];
}
function readJsonCookie(name: string): any | null {
  const raw = getCookie(name);
  if (!raw) return null;
  try { return JSON.parse(decodeURIComponent(raw)); } catch { return null; }
}
```

*(Also read `_fbp`, `_fbc`, and `_ttp` cookies on signup/checkout and send them with `attr_ctx` to your backend.)*

### Step B — Backend: Attach Identity to Stripe Customer, Checkout & Subscription

```ts
// 1. Ensure Customer carries canonical member_id
await stripe.customers.update(stripeCustomerId, {
  metadata: { member_id: String(member.id) },
});

// 2. Attach member_id + canonical order_id to Checkout Session & Subscription
await stripe.checkout.sessions.create({
  customer: stripeCustomerId,
  client_reference_id: String(member.id),
  metadata: {
    member_id: String(member.id),
    order_id: String(order.id), // Canonical dedup key
    conversion_kind: isSubscription ? "subscription_start" : "credit_pack",
  },
  subscription_data: isSubscription
    ? { metadata: { member_id: String(member.id), initial_order_id: String(order.id) } }
    : undefined,
});
```

### Step C — Backend: PII Normalization + SHA-256 Helper (Platform-Specific Rules)

```ts
import { createHash } from "node:crypto";

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function hashEmailMetaOrTikTok(email?: string | null): string | undefined {
  if (!email) return undefined;
  return sha256Hex(email.trim().toLowerCase());
}

export function hashEmailGoogle(email?: string | null): string | undefined {
  if (!email) return undefined;
  const [local, domain] = email.trim().toLowerCase().split("@");
  if (!local || !domain) return undefined;
  const normalizedLocal = domain === "gmail.com" || domain === "googlemail.com" ? local.replace(/\./g, "") : local;
  return sha256Hex(`${normalizedLocal}@${domain}`);
}

export function hashPhoneMetaDigitsOnly(phone?: string | null): string | undefined {
  if (!phone) return undefined;
  const digits = phone.replace(/[^0-9]/g, "");
  return digits ? sha256Hex(digits) : undefined;
}

export function hashPhoneTikTokOrGoogleE164(phone?: string | null): string | undefined {
  if (!phone) return undefined;
  const digits = phone.replace(/[^0-9]/g, "");
  return digits ? sha256Hex(`+${digits}`) : undefined; // Keep leading '+' for TikTok & Google E.164
}
```

### Step D — Backend: Stripe Webhook → Multi-Platform Conversion Dispatcher

- Trigger **only** on positive-amount paid settlement:
  - One-time payment: `checkout.session.completed` (`mode === "payment"`, `payment_status === "paid"`, `amount_total > 0`).
  - Subscription new conversion: `invoice.paid` (`amount_paid > 0`) where **no prior positive-amount invoice exists for that `subscription_id`** (covers both `subscription_create` and `$0` trial → first paid `subscription_cycle`).
- **Skip** subsequent `subscription_cycle` auto-renewals and `amount_paid === 0` invoices for acquisition `Purchase`.
- Key idempotency on **`(order_id, platform, event_name)`** (status: `pending → sent | failed | skipped`) so one platform's success never blocks another and failures retry per platform.
- Fill in exact platform payload below: `<Insert platform-specific Meta CAPI / Google Offline Upload / TikTok Events API snippet from references/platforms/>`.

## 4. Acceptance Criteria (Self-Verification Checklist)

- [ ] Landing on `https://<www-domain>/?utm_source=facebook&utm_medium=paid_social&utm_campaign=123&fbclid=TestCase123` sets `attr_ctx` and `_fbc` cookies with `Domain=.<root-domain>`.
- [ ] Navigating to `https://<app-domain>` preserves `attr_ctx`, `_fbp`, and `_fbc`.
- [ ] Completing signup persists `member_id` + attribution record in DB and fires browser + server `CompleteRegistration` with identical `event_id = reg_<member_id>`.
- [ ] Completing a Stripe test checkout writes `metadata.member_id` and `metadata.order_id` on Stripe, fires **one** deduplicated `Purchase` event with exact `value` (in major currency units, e.g., `35.00`, not cents) and `currency`.
- [ ] Replaying the same Stripe webhook does **not** emit a second conversion.
- [ ] A `$0` trial/upgrade or `subscription_cycle` renewal invoice does **not** fire the new-acquisition `Purchase` event.
- [ ] Payload passes `bun skills/ads-attribution-tracking/scripts/verify-capi-payload.ts --input <sample.json> --platform <meta|google>` with 0 errors.
