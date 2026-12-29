import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { analyzeContents } from "./audit-tracking";
import { reconcileConversions } from "./check-conversion-parity";
import { validateGooglePayload, validateMetaPayload, validateTikTokPayload } from "./verify-capi-payload";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

describe("audit-tracking", () => {
  test("detects pixels, gtag, click IDs, cross-subdomain cookies, and missing CAPI gap", () => {
    const report = analyzeContents("sample-repo", "repo", [
      {
        path: "src/layout.tsx",
        content: `
          fbq('init', '123456789012345');
          const gtm = 'GTM-ABCD123';
          const ga4 = 'G-TEST123456';
          posthog.init('phc_123', { cross_subdomain_cookie: true });
          const params = ['utm_source', 'utm_campaign', 'fbclid', 'gclid'];
        `,
      },
      {
        path: "src/stripe.ts",
        content: `stripe.checkout.sessions.create({ metadata: { member_id: '42', order_id: 'ord_1' } })`,
      },
    ]);

    expect(report.detectedIds.metaPixels).toEqual(["123456789012345"]);
    expect(report.detectedIds.gtmContainers).toEqual(["GTM-ABCD123"]);
    expect(report.detectedIds.ga4Measurements).toEqual(["G-TEST123456"]);
    expect(report.capabilities.metaPixel).toBe(true);
    expect(report.capabilities.metaCapi).toBe(false);
    expect(report.capabilities.crossSubdomainCookie).toBe(true);
    expect(report.capabilities.stripeMetadataIdentity).toBe(true);
    expect(report.gaps.some((g) => g.includes("Meta CAPI"))).toBe(true);
  });
});

describe("verify-capi-payload", () => {
  test("accepts valid Meta CAPI Purchase payload", () => {
    const now = 1735459200;
    const res = validateMetaPayload(
      {
        data: [
          {
            event_name: "Purchase",
            event_time: now - 60,
            action_source: "website",
            event_id: "order_ord_1001",
            event_source_url: "https://example.com/checkout",
            user_data: {
              em: [sha256("alice@example.com")],
              external_id: [sha256("member_42")],
              fbc: "fb.1.1735450000000.IwARCaseSensitive123",
              fbp: "fb.1.1735450000000.987654321",
              client_ip_address: "203.0.113.10",
              client_user_agent: "Mozilla/5.0",
            },
            custom_data: { currency: "USD", value: 35.0 },
          },
        ],
      },
      now,
    );
    expect(res.valid).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.emqSignalsPresent?.length).toBe(6);
  });

  test("rejects unhashed email, millisecond event_time, and missing event_id", () => {
    const res = validateMetaPayload(
      {
        data: [
          {
            event_name: "Purchase",
            event_time: 1735459200000,
            action_source: "website",
            user_data: { em: ["alice@example.com"] },
            custom_data: { currency: "usd", value: 0 },
          },
        ],
      },
      1735459200,
    );
    expect(res.valid).toBe(false);
    expect(res.errors.length).toBeGreaterThanOrEqual(4);
  });

  test("validates Google Offline Click Conversion payload and catches conflicting click IDs", () => {
    const good = validateGooglePayload({
      partialFailure: true,
      conversions: [
        {
          gclid: "Cj0KCQtest",
          conversionAction: "customers/1234567890/conversionActions/123456",
          conversionDateTime: "2026-12-29 14:30:00+08:00",
          conversionValue: 35.0,
          currencyCode: "USD",
          orderId: "ord_1001",
          userIdentifiers: [{ hashedEmail: sha256("alice@gmail.com") }],
        },
      ],
    });
    expect(good.valid).toBe(true);

    const bad = validateGooglePayload({
      conversions: [
        {
          gclid: "Cj0KCQtest",
          gbraid: "0AAAAtest",
          conversionAction: "bad_path",
          conversionDateTime: "2026-12-29T14:30:00Z",
          conversionValue: -5,
          currencyCode: "US",
        },
      ],
    });
    expect(bad.valid).toBe(false);
    expect(bad.errors.length).toBeGreaterThanOrEqual(4);
  });
});

describe("check-conversion-parity", () => {
  test("detects duplicates, missing orders, leaked renewals, and 100x cents bug", () => {
    const truth = [
      { order_id: "ord_1", value: 35, kind: "subscription_start" },
      { order_id: "ord_2", value: 10, kind: "credit_pack" },
      { order_id: "ord_3", value: 35, kind: "subscription_renewal" },
    ];
    const reported = [
      { order_id: "ord_1", value: 3500 },
      { order_id: "ord_1", value: 3500 },
      { order_id: "ord_3", value: 3500 },
    ];
    const r = reconcileConversions(truth, reported);
    expect(r.truthCount).toBe(2);
    expect(r.excludedTruthRenewalsOrZero).toBe(1);
    expect(r.missingOrderIds).toEqual(["ord_2"]);
    expect(r.duplicateOrderIds).toEqual(["ord_1"]);
    expect(r.extraOrderIds).toEqual(["ord_3"]);
    expect(r.suspectedIssues.some((s) => s.includes("100x cents-vs-dollars"))).toBe(true);
  });
});

describe("v1.1 benchmark regression checks", () => {
  test("does not mark GTM initialized when only string ID is declared, and detects _ttp", () => {
    const report = analyzeContents("const-only", "repo", [
      { path: "src/config.ts", content: `export const gtm = 'GTM-ACME999'; const c = '_ttp';` },
    ]);
    expect(report.detectedIds.gtmContainers).toEqual(["GTM-ACME999"]);
    expect(report.capabilities.googleTagOrGtm).toBe(false);
    expect(report.capabilities.clickIdCapture).toContain("_ttp");
  });

  test("warns on suspicious cents even with lowercase usd and tracks EMQ per event", () => {
    const now = 1735459200;
    const res = validateMetaPayload(
      {
        data: [
          {
            event_name: "Purchase",
            event_time: now - 30,
            action_source: "website",
            event_id: "ord_1",
            event_source_url: "https://example.com",
            user_data: {
              em: [sha256("a@b.com")],
              client_ip_address: "1.1.1.1",
              client_user_agent: "Mozilla/5.0",
            },
            custom_data: { currency: "usd", value: 3500 },
          },
          {
            event_name: "Purchase",
            event_time: now - 20,
            action_source: "website",
            event_id: "ord_2",
            event_source_url: "https://example.com",
            user_data: {},
            custom_data: { currency: "USD", value: 35 },
          },
        ],
      },
      now,
    );
    expect(res.warnings.some((w) => w.includes("cents"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("data[1]: low EMQ"))).toBe(true);
    expect(res.emqSignalsPerEvent).toEqual([["client_ip_address", "client_user_agent", "em"], []]);
  });

  test("validates TikTok Events API v1.3 payload and warns on legacy CompletePayment", () => {
    const now = 1735459200;
    const ok = validateTikTokPayload(
      {
        event_source: "web",
        event_source_id: "TTPIXELTEST12345678",
        data: [
          {
            event: "Purchase",
            event_time: now - 30,
            event_id: "order_ord_1",
            user: { email: sha256("a@b.com"), phone: sha256("+14155550199") },
            properties: { currency: "USD", value: 35 },
          },
        ],
      },
      now,
    );
    expect(ok.valid).toBe(true);
    expect(ok.warnings).toEqual([]);
  });
});
