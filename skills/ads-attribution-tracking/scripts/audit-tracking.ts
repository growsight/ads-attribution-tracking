#!/usr/bin/env bun
/**
 * audit-tracking.ts
 * Static codebase & optional live URL auditor for paid ad attribution and tracking.
 *
 * Usage:
 *   bun audit-tracking.ts --root /path/to/repo [--format json|md]
 *   bun audit-tracking.ts --url https://example.com [--format json|md]
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";

export interface AuditFinding {
  category: string;
  signal: string;
  files: string[];
  matches: string[];
}

export interface AuditReport {
  target: string;
  mode: "repo" | "url";
  scannedFiles: number;
  detectedIds: {
    metaPixels: string[];
    gtmContainers: string[];
    ga4Measurements: string[];
    googleAdsConversions: string[];
    tiktokPixels: string[];
  };
  capabilities: {
    metaPixel: boolean;
    metaCapi: boolean;
    googleTagOrGtm: boolean;
    googleEnhancedOrOffline: boolean;
    tiktokPixel: boolean;
    xPixel: boolean;
    posthog: boolean;
    amplitudeOrMixpanel: boolean;
    clarity: boolean;
    crossSubdomainCookie: boolean;
    clickIdCapture: string[];
    utmCapture: boolean;
    stripeIntegration: boolean;
    stripeMetadataIdentity: boolean;
    eventIdDedup: boolean;
  };
  gaps: string[];
  findings: AuditFinding[];
}

const IGNORE_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  "dist",
  "build",
  "out",
  ".turbo",
  ".vercel",
  ".wrangler",
  "coverage",
  ".scratch",
]);

const SCAN_EXTS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".html",
  ".vue",
  ".svelte",
  ".py",
  ".go",
  ".rb",
]);

function walkFiles(dir: string, acc: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return acc;
  }
  for (const name of entries) {
    if (IGNORE_DIRS.has(name)) continue;
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      walkFiles(full, acc);
    } else if (st.isFile() && SCAN_EXTS.has(extname(name).toLowerCase()) && st.size < 512_000) {
      // Skip test files so mock fixtures don't pollute live tracking detection
      if (/\.(test|spec)\.[^.]+$/.test(name)) continue;
      acc.push(full);
    }
  }
  return acc;
}

function addUnique(set: Set<string>, values: Iterable<string>) {
  for (const v of values) {
    if (v) set.add(v);
  }
}

export function analyzeContents(
  target: string,
  mode: "repo" | "url",
  items: Array<{ path: string; content: string }>,
): AuditReport {
  const metaPixels = new Set<string>();
  const gtmContainers = new Set<string>();
  const ga4Measurements = new Set<string>();
  const googleAdsConversions = new Set<string>();
  const tiktokPixels = new Set<string>();
  const clickIdCapture = new Set<string>();

  const signalFiles = new Map<string, Set<string>>();
  const signalMatches = new Map<string, Set<string>>();

  const record = (key: string, file: string, match?: string) => {
    if (!signalFiles.has(key)) signalFiles.set(key, new Set());
    signalFiles.get(key)!.add(file);
    if (match) {
      if (!signalMatches.has(key)) signalMatches.set(key, new Set());
      if (signalMatches.get(key)!.size < 10) signalMatches.get(key)!.add(match);
    }
  };

  for (const { path, content } of items) {
    // IDs
    addUnique(
      metaPixels,
      Array.from(content.matchAll(/fbq\s*\(\s*['"]init['"]\s*,\s*['"](\d{10,20})['"]/g), (m) => m[1]),
    );
    addUnique(gtmContainers, Array.from(content.matchAll(/\b(GTM-[A-Z0-9]{5,12})\b/g), (m) => m[1]));
    addUnique(ga4Measurements, Array.from(content.matchAll(/\b(G-[A-Z0-9]{8,12})\b/g), (m) => m[1]));
    addUnique(
      googleAdsConversions,
      Array.from(content.matchAll(/\b(AW-\d{8,12})\b/g), (m) => m[1]),
    );
    addUnique(
      tiktokPixels,
      Array.from(content.matchAll(/ttq\.load\s*\(\s*['"]([A-Z0-9]{10,25})['"]/g), (m) => m[1]),
    );

    if (/\bfbq\s*\(|connect\.facebook\.net\/.*fbevents\.js/i.test(content)) record("metaPixel", path);
    if (/graph\.facebook\.com\/v\d+(?:\.\d+)?\/.*\/events|adsPixel\/createEvents|ConversionsAPI/i.test(content)) {
      record("metaCapi", path);
    }
    if (/\bgtag\s*\(|googletagmanager\.com\/(gtm|gtag)\.js/i.test(content)) {
      record("googleTagOrGtm", path);
    }
    if (/uploadClickConversions|uploadConversionAdjustments|sha256_email_address|enhanced_conversions/i.test(content)) {
      record("googleEnhancedOrOffline", path);
    }
    if (/\bttq\.(load|track)\s*\(|analytics\.tiktok\.com/i.test(content)) record("tiktokPixel", path);
    if (/\btwq\s*\(|static\.ads-twitter\.com/i.test(content)) record("xPixel", path);
    if (/posthog-js|posthog\.init|posthog\.capture/i.test(content)) record("posthog", path);
    if (/amplitude\.init|mixpanel\.init|@amplitude\/analytics|mixpanel-browser/i.test(content)) {
      record("amplitudeOrMixpanel", path);
    }
    if (/clarity\.ms\/tag|window\.clarity|clarity\s*\(\s*['"]identify['"]/i.test(content)) {
      record("clarity", path);
    }
    if (/cross_subdomain_cookie\s*:\s*true|Domain=\.[a-z0-9.-]+/i.test(content)) {
      record("crossSubdomainCookie", path);
    }

    for (const cid of ["fbclid", "_fbc", "_fbp", "gclid", "gbraid", "wbraid", "ttclid", "_ttp", "twclid"]) {
      if (new RegExp(`\\b${cid}\\b`).test(content)) {
        clickIdCapture.add(cid);
        record("clickIdCapture", path, cid);
      }
    }

    if (/\butm_source\b|\butm_campaign\b/.test(content)) record("utmCapture", path);
    if (/stripe|checkout\.sessions\.create|checkout\.session\.completed/i.test(content)) {
      record("stripeIntegration", path);
    }
    if (
      /stripe|checkout/i.test(content) &&
      /\b(member_id|memberId|user_id)\b/.test(content) &&
      /\b(order_id|orderId|metadata)\b/.test(content)
    ) {
      record("stripeMetadataIdentity", path);
    }
    if (/\beventID\b|\bevent_id\b|transaction_id/.test(content)) {
      record("eventIdDedup", path);
    }
  }

  const has = (k: string) => (signalFiles.get(k)?.size ?? 0) > 0;

  const capabilities = {
    metaPixel: has("metaPixel") || metaPixels.size > 0,
    metaCapi: has("metaCapi"),
    googleTagOrGtm: has("googleTagOrGtm"),
    googleEnhancedOrOffline: has("googleEnhancedOrOffline"),
    tiktokPixel: has("tiktokPixel") || tiktokPixels.size > 0,
    xPixel: has("xPixel"),
    posthog: has("posthog"),
    amplitudeOrMixpanel: has("amplitudeOrMixpanel"),
    clarity: has("clarity"),
    crossSubdomainCookie: has("crossSubdomainCookie"),
    clickIdCapture: Array.from(clickIdCapture).sort(),
    utmCapture: has("utmCapture"),
    stripeIntegration: has("stripeIntegration"),
    stripeMetadataIdentity: has("stripeMetadataIdentity"),
    eventIdDedup: has("eventIdDedup"),
  };

  const gaps: string[] = [];
  if (!capabilities.metaCapi) gaps.push("No server-side Meta CAPI dispatch detected in scanned code.");
  if (!capabilities.googleEnhancedOrOffline) {
    gaps.push("No Google Enhanced Conversions (hashed user_data) or Offline Click Conversion upload detected.");
  }
  if (!capabilities.crossSubdomainCookie) {
    gaps.push("No explicit cross-subdomain cookie configuration (Domain=.<root> or cross_subdomain_cookie: true) detected.");
  }
  if (!capabilities.clickIdCapture.includes("fbclid") || !capabilities.clickIdCapture.includes("gclid")) {
    gaps.push(
      `Incomplete click ID capture: found [${capabilities.clickIdCapture.join(", ") || "none"}]; missing fbclid and/or gclid.`,
    );
  }
  if (!capabilities.eventIdDedup) {
    gaps.push("No deterministic event_id / eventID / transaction_id deduplication key detected.");
  }

  const findings: AuditFinding[] = Array.from(signalFiles.entries()).map(([signal, files]) => ({
    category: "tracking_signal",
    signal,
    files: Array.from(files).sort().slice(0, 15),
    matches: Array.from(signalMatches.get(signal) ?? []),
  }));

  return {
    target,
    mode,
    scannedFiles: items.length,
    detectedIds: {
      metaPixels: Array.from(metaPixels).sort(),
      gtmContainers: Array.from(gtmContainers).sort(),
      ga4Measurements: Array.from(ga4Measurements).sort(),
      googleAdsConversions: Array.from(googleAdsConversions).sort(),
      tiktokPixels: Array.from(tiktokPixels).sort(),
    },
    capabilities,
    gaps,
    findings,
  };
}

export function auditRepo(rootPath: string): AuditReport {
  const files = walkFiles(rootPath);
  const items = files.map((full) => ({
    path: relative(rootPath, full),
    content: readFileSync(full, "utf8"),
  }));
  return analyzeContents(rootPath, "repo", items);
}

export async function auditUrl(url: string): Promise<AuditReport> {
  const res = await fetch(url, { redirect: "follow" });
  const html = await res.text();
  return analyzeContents(res.url || url, "url", [{ path: res.url || url, content: html }]);
}

export function formatMarkdown(report: AuditReport): string {
  const lines: string[] = [
    `# Tracking Audit Summary (${report.mode})`,
    `- **Target**: \`${report.target}\``,
    `- **Scanned files/pages**: ${report.scannedFiles}`,
    "",
    "## Detected IDs",
    `- Meta Pixels: ${report.detectedIds.metaPixels.join(", ") || "none"}`,
    `- GTM Containers: ${report.detectedIds.gtmContainers.join(", ") || "none"}`,
    `- GA4 Measurement IDs: ${report.detectedIds.ga4Measurements.join(", ") || "none"}`,
    `- Google Ads Conversion IDs: ${report.detectedIds.googleAdsConversions.join(", ") || "none"}`,
    `- TikTok Pixels: ${report.detectedIds.tiktokPixels.join(", ") || "none"}`,
    "",
    "## Capability Matrix",
    `- Meta Pixel: ${report.capabilities.metaPixel ? "yes" : "no"} | Meta CAPI: ${report.capabilities.metaCapi ? "yes" : "no"}`,
    `- Google Tag/GTM: ${report.capabilities.googleTagOrGtm ? "yes" : "no"} | Enhanced/Offline: ${report.capabilities.googleEnhancedOrOffline ? "yes" : "no"}`,
    `- Cross-subdomain cookie: ${report.capabilities.crossSubdomainCookie ? "yes" : "no"}`,
    `- Click IDs captured: ${report.capabilities.clickIdCapture.join(", ") || "none"}`,
    `- UTM capture: ${report.capabilities.utmCapture ? "yes" : "no"} | Dedup key: ${report.capabilities.eventIdDedup ? "yes" : "no"}`,
    `- Stripe integration: ${report.capabilities.stripeIntegration ? "yes" : "no"} | Stripe identity metadata: ${report.capabilities.stripeMetadataIdentity ? "yes" : "no"}`,
    "",
    "## Detected Gaps",
    ...(report.gaps.length > 0 ? report.gaps.map((g) => `- ${g}`) : ["- None"]),
  ];
  return lines.join("\n");
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const getArg = (flag: string) => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : undefined;
  };
  const root = getArg("--root");
  const url = getArg("--url");
  const format = getArg("--format") ?? "md";

  if (!root && !url) {
    console.error("Usage: bun audit-tracking.ts --root <dir> | --url <https://...> [--format md|json]");
    process.exit(1);
  }

  const report = root ? auditRepo(root) : await auditUrl(url!);
  console.log(format === "json" ? JSON.stringify(report, null, 2) : formatMarkdown(report));
}
