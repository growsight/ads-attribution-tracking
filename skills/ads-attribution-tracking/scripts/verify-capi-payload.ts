#!/usr/bin/env bun
/**
 * verify-capi-payload.ts
 * Deterministic validator for Meta CAPI and Google Ads Offline/Enhanced Conversion payloads.
 * Optionally sends a validated Meta test event when --send-test is passed with META_ACCESS_TOKEN.
 *
 * Usage:
 *   bun verify-capi-payload.ts --input payload.json --platform meta
 *   bun verify-capi-payload.ts --input payload.json --platform google
 *   META_ACCESS_TOKEN=... bun verify-capi-payload.ts --input payload.json --platform meta --send-test --pixel-id 123 --test-code TEST123
 */

import { readFileSync } from "node:fs";

export interface ValidationResult {
  platform: "meta" | "google" | "tiktok";
  valid: boolean;
  errors: string[];
  warnings: string[];
  emqSignalsPresent?: string[];
  emqSignalsPerEvent?: string[][];
}

const SHA256_RE = /^[a-f0-9]{64}$/;
const ISO_CURRENCY_RE = /^[A-Z]{3}$/;
const FBC_RE = /^fb\.1\.\d{10,16}\..+/;
const FBP_RE = /^fb\.1\.\d{10,16}\.\d+$/;
const GOOGLE_DT_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/;

function ensureHashedArray(
  val: unknown,
  fieldName: string,
  errors: string[],
  label: string,
): boolean {
  if (val === undefined) return false;
  const arr = Array.isArray(val) ? val : [val];
  if (arr.length === 0) return false;
  for (const item of arr) {
    if (typeof item !== "string" || !SHA256_RE.test(item)) {
      errors.push(`${label}: user_data.${fieldName} must be lowercase 64-char SHA-256 hex (never raw PII).`);
      return false;
    }
  }
  return true;
}

export function validateMetaPayload(payload: any, nowSec = Math.floor(Date.now() / 1000)): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const allEmqSignals = new Set<string>();
  const emqSignalsPerEvent: string[][] = [];

  if (!payload || !Array.isArray(payload.data) || payload.data.length === 0) {
    return { platform: "meta", valid: false, errors: ["Payload must contain non-empty `data` array."], warnings };
  }

  payload.data.forEach((ev: any, idx: number) => {
    const label = `data[${idx}]`;
    const eventEmq = new Set<string>();
    if (!ev.event_name || typeof ev.event_name !== "string") {
      errors.push(`${label}: missing string event_name.`);
    }
    if (typeof ev.event_time !== "number" || !Number.isInteger(ev.event_time)) {
      errors.push(`${label}: event_time must be an integer Unix timestamp in seconds.`);
    } else {
      if (ev.event_time > 1e12) {
        errors.push(`${label}: event_time appears to be in milliseconds; Meta CAPI requires Unix seconds.`);
      } else if (ev.event_time > nowSec + 300) {
        errors.push(`${label}: event_time is in the future.`);
      } else if (nowSec - ev.event_time > 7 * 86400) {
        errors.push(`${label}: event_time is older than 7 days (Meta CAPI rejects events > 7d old).`);
      }
    }
    if (ev.action_source !== "website" && ev.action_source !== "app" && ev.action_source !== "system_generated") {
      warnings.push(`${label}: action_source is "${ev.action_source ?? ""}" (expected "website" for web/Stripe flows).`);
    }
    if (!ev.event_id || typeof ev.event_id !== "string") {
      errors.push(`${label}: missing event_id (required for Pixel + CAPI deduplication).`);
    }
    if (ev.action_source === "website" && (!ev.event_source_url || !/^https?:\/\//.test(ev.event_source_url))) {
      warnings.push(`${label}: missing valid https event_source_url (recommended for website events).`);
    }

    const ud = ev.user_data ?? {};
    if (ensureHashedArray(ud.em, "em", errors, label)) eventEmq.add("em");
    if (ensureHashedArray(ud.ph, "ph", errors, label)) eventEmq.add("ph");
    if (ensureHashedArray(ud.external_id, "external_id", errors, label)) eventEmq.add("external_id");

    if (ud.fbc) {
      if (typeof ud.fbc !== "string" || !FBC_RE.test(ud.fbc)) {
        errors.push(`${label}: user_data.fbc invalid format (expected fb.1.<unix_ms>.<fbclid>).`);
      } else {
        eventEmq.add("fbc");
      }
    }
    if (ud.fbp) {
      if (typeof ud.fbp !== "string" || !FBP_RE.test(ud.fbp)) {
        errors.push(`${label}: user_data.fbp invalid format (expected fb.1.<unix_ms>.<rand>).`);
      } else {
        eventEmq.add("fbp");
      }
    }
    if (typeof ud.client_ip_address === "string" && ud.client_ip_address.length > 0) {
      eventEmq.add("client_ip_address");
    }
    if (typeof ud.client_user_agent === "string" && ud.client_user_agent.length > 0) {
      eventEmq.add("client_user_agent");
    }

    for (const s of eventEmq) allEmqSignals.add(s);
    emqSignalsPerEvent.push(Array.from(eventEmq).sort());

    if (eventEmq.size < 3) {
      warnings.push(
        `${label}: low EMQ signal coverage (${eventEmq.size} signals: [${Array.from(eventEmq).join(", ")}]). Add em, external_id, fbp/fbc, client_ip_address, client_user_agent.`,
      );
    }

    if (ev.event_name === "Purchase") {
      const cd = ev.custom_data ?? {};
      if (typeof cd.currency !== "string" || !ISO_CURRENCY_RE.test(cd.currency)) {
        errors.push(`${label}: Purchase requires custom_data.currency as 3-letter uppercase ISO code (e.g., USD).`);
      }
      if (typeof cd.value !== "number" || Number.isNaN(cd.value) || cd.value <= 0) {
        errors.push(`${label}: Purchase requires positive numeric custom_data.value (major units, not $0).`);
      } else if (
        typeof cd.currency === "string" &&
        cd.currency.toUpperCase() === "USD" &&
        cd.value >= 1000 &&
        Number.isInteger(cd.value) &&
        cd.value % 100 === 0
      ) {
        warnings.push(`${label}: custom_data.value=${cd.value} USD looks suspiciously like Stripe minor units (cents). Verify division by 100.`);
      }
    }
  });

  return {
    platform: "meta",
    valid: errors.length === 0,
    errors,
    warnings,
    emqSignalsPresent: Array.from(allEmqSignals).sort(),
    emqSignalsPerEvent,
  };
}

export function validateGooglePayload(payload: any): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const conversions = payload?.conversions;
  if (!Array.isArray(conversions) || conversions.length === 0) {
    return {
      platform: "google",
      valid: false,
      errors: ["Payload must contain non-empty `conversions` array."],
      warnings,
    };
  }

  if (payload.partialFailure !== true) {
    warnings.push("Recommend setting `partialFailure: true` so one bad row does not reject the entire upload batch.");
  }

  conversions.forEach((c: any, idx: number) => {
    const label = `conversions[${idx}]`;
    if (!c.conversionAction || !/^customers\/\d+\/conversionActions\/\d+$/.test(c.conversionAction)) {
      errors.push(`${label}: conversionAction must match customers/<customerId>/conversionActions/<actionId>.`);
    }
    if (!c.conversionDateTime || !GOOGLE_DT_RE.test(c.conversionDateTime)) {
      errors.push(`${label}: conversionDateTime must match "yyyy-mm-dd hh:mm:ss+|-hh:mm".`);
    }

    const clickIds = [c.gclid, c.gbraid, c.wbraid].filter(Boolean);
    if (clickIds.length > 1) {
      errors.push(`${label}: provide at most ONE of gclid, gbraid, or wbraid per conversion.`);
    }
    const hasUserIdentifiers = Array.isArray(c.userIdentifiers) && c.userIdentifiers.length > 0;
    if (clickIds.length === 0 && !hasUserIdentifiers) {
      errors.push(`${label}: must provide a click ID (gclid/gbraid/wbraid) or hashed userIdentifiers.`);
    }

    if (hasUserIdentifiers) {
      for (const uid of c.userIdentifiers) {
        if (uid.hashedEmail !== undefined && !SHA256_RE.test(String(uid.hashedEmail))) {
          errors.push(`${label}: userIdentifiers.hashedEmail must be lowercase 64-char SHA-256 hex.`);
        }
        if (uid.hashedPhoneNumber !== undefined && !SHA256_RE.test(String(uid.hashedPhoneNumber))) {
          errors.push(`${label}: userIdentifiers.hashedPhoneNumber must be lowercase 64-char SHA-256 hex.`);
        }
      }
    }

    if (typeof c.conversionValue !== "number" || c.conversionValue <= 0) {
      errors.push(`${label}: conversionValue must be a positive number in major currency units.`);
    }
    if (typeof c.currencyCode !== "string" || !ISO_CURRENCY_RE.test(c.currencyCode)) {
      errors.push(`${label}: currencyCode must be a 3-letter uppercase ISO code (e.g., USD).`);
    }
    if (!c.orderId || typeof c.orderId !== "string") {
      warnings.push(`${label}: missing orderId (strongly recommended for deduplication & conversion adjustments).`);
    }
  });

  return { platform: "google", valid: errors.length === 0, errors, warnings };
}

export function validateTikTokPayload(payload: any, nowSec = Math.floor(Date.now() / 1000)): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!payload || payload.event_source !== "web" || !payload.event_source_id) {
    errors.push("Payload must include event_source='web' and non-empty event_source_id (TikTok Pixel ID).");
  }
  if (!Array.isArray(payload?.data) || payload.data.length === 0) {
    return { platform: "tiktok", valid: false, errors: [...errors, "Payload must contain non-empty `data` array."], warnings };
  }

  payload.data.forEach((ev: any, idx: number) => {
    const label = `data[${idx}]`;
    if (!ev.event || typeof ev.event !== "string") {
      errors.push(`${label}: missing string event name.`);
    } else if (ev.event === "CompletePayment") {
      warnings.push(`${label}: event="CompletePayment" is legacy; TikTok Events API v1.3 recommends "Purchase".`);
    }
    if (typeof ev.event_time !== "number" || !Number.isInteger(ev.event_time) || ev.event_time > 1e12) {
      errors.push(`${label}: event_time must be an integer Unix timestamp in seconds.`);
    } else if (nowSec - ev.event_time > 7 * 86400) {
      warnings.push(`${label}: event_time is older than 7 days.`);
    }
    if (!ev.event_id || typeof ev.event_id !== "string") {
      errors.push(`${label}: missing event_id (required for Pixel + Events API deduplication).`);
    }
    const u = ev.user ?? {};
    for (const f of ["email", "phone", "external_id"]) {
      if (u[f] !== undefined && (typeof u[f] !== "string" || !SHA256_RE.test(u[f]))) {
        errors.push(`${label}: user.${f} must be lowercase 64-char SHA-256 hex.`);
      }
    }
    if (ev.event === "Purchase" || ev.event === "CompletePayment") {
      const p = ev.properties ?? {};
      if (typeof p.currency !== "string" || !ISO_CURRENCY_RE.test(p.currency)) {
        errors.push(`${label}: properties.currency must be a 3-letter uppercase ISO code.`);
      }
      if (typeof p.value !== "number" || p.value <= 0) {
        errors.push(`${label}: properties.value must be a positive number in major currency units.`);
      }
    }
  });

  return { platform: "tiktok", valid: errors.length === 0, errors, warnings };
}

async function sendMetaTestEvent(pixelId: string, testCode: string, payload: any) {
  const token = process.env.META_ACCESS_TOKEN;
  if (!token) {
    throw new Error("META_ACCESS_TOKEN env var is required when using --send-test.");
  }
  const body = { ...payload, test_event_code: testCode };
  const url = `https://graph.facebook.com/v26.0/${encodeURIComponent(pixelId)}/events?access_token=${encodeURIComponent(token)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) {
    throw new Error(`Meta Graph API error (${res.status}): ${JSON.stringify(json)}`);
  }
  return json;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const getArg = (flag: string) => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : undefined;
  };
  const inputPath = getArg("--input");
  const platform = getArg("--platform") as "meta" | "google" | "tiktok" | undefined;
  const sendTest = args.includes("--send-test");

  if (!inputPath || (platform !== "meta" && platform !== "google" && platform !== "tiktok")) {
    console.error("Usage: bun verify-capi-payload.ts --input <payload.json> --platform <meta|google|tiktok> [--send-test --pixel-id <id> --test-code <code>]");
    process.exit(1);
  }

  const payload = JSON.parse(readFileSync(inputPath, "utf8"));
  const result =
    platform === "meta"
      ? validateMetaPayload(payload)
      : platform === "google"
        ? validateGooglePayload(payload)
        : validateTikTokPayload(payload);
  console.log(JSON.stringify(result, null, 2));

  if (!result.valid) process.exit(2);

  if (sendTest) {
    if (platform !== "meta") {
      console.error("--send-test is currently supported for --platform meta (use tap for Google Ads live uploads).");
      process.exit(1);
    }
    const pixelId = getArg("--pixel-id");
    const testCode = getArg("--test-code");
    if (!pixelId || !testCode) {
      console.error("--send-test requires --pixel-id and --test-code.");
      process.exit(1);
    }
    const apiRes = await sendMetaTestEvent(pixelId, testCode, payload);
    console.log(JSON.stringify({ metaTestResponse: apiRes }, null, 2));
  }
}
