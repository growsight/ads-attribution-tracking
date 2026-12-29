#!/usr/bin/env bun
/**
 * check-conversion-parity.ts
 * Reconciles canonical billing truth (e.g., Stripe paid new conversions) against
 * ad-platform reported/dispatched conversion logs to detect under-reporting, duplicates,
 * leaked renewals, and cents-vs-dollars bugs.
 *
 * Usage:
 *   bun check-conversion-parity.ts --truth stripe.json --reported meta.json
 */

import { readFileSync } from "node:fs";

export interface ConversionRecord {
  order_id: string;
  value: number;
  currency?: string;
  kind?: string; // e.g. subscription_start, credit_pack, subscription_renewal
}

export interface ParityReport {
  truthCount: number;
  truthRevenue: number;
  excludedTruthRenewalsOrZero: number;
  reportedTotalEvents: number;
  reportedUniqueOrders: number;
  reportedRevenue: number;
  coverageRate: number;
  duplicateRate: number;
  valueDeltaPct: number;
  missingOrderIds: string[];
  duplicateOrderIds: string[];
  extraOrderIds: string[];
  suspectedIssues: string[];
}

export function reconcileConversions(
  truthRaw: ConversionRecord[],
  reportedRaw: ConversionRecord[],
): ParityReport {
  const truthValid: ConversionRecord[] = [];
  let excludedTruthRenewalsOrZero = 0;

  for (const r of truthRaw) {
    if (r.kind === "subscription_renewal" || r.kind === "subscription_cycle" || r.value <= 0) {
      excludedTruthRenewalsOrZero++;
      continue;
    }
    truthValid.push(r);
  }

  const truthMap = new Map<string, ConversionRecord>();
  for (const r of truthValid) {
    truthMap.set(r.order_id, r);
  }

  const reportedCounts = new Map<string, number>();
  const reportedValuesByOrder = new Map<string, number[]>();
  let reportedRevenue = 0;
  for (const r of reportedRaw) {
    reportedCounts.set(r.order_id, (reportedCounts.get(r.order_id) ?? 0) + 1);
    const list = reportedValuesByOrder.get(r.order_id) ?? [];
    list.push(Number(r.value) || 0);
    reportedValuesByOrder.set(r.order_id, list);
    reportedRevenue += Number(r.value) || 0;
  }

  const truthRevenue = Array.from(truthMap.values()).reduce((sum, r) => sum + (Number(r.value) || 0), 0);

  const missingOrderIds: string[] = [];
  const suspectedCentsOrderIds: string[] = [];
  let matchedCount = 0;
  for (const [id, truthRow] of truthMap.entries()) {
    if (reportedCounts.has(id)) {
      matchedCount++;
      const vals = reportedValuesByOrder.get(id) ?? [];
      if (truthRow.value > 0 && vals.some((v) => v / truthRow.value >= 95 && v / truthRow.value <= 105)) {
        suspectedCentsOrderIds.push(id);
      }
    } else {
      missingOrderIds.push(id);
    }
  }

  const duplicateOrderIds: string[] = [];
  const extraOrderIds: string[] = [];
  for (const [id, count] of reportedCounts.entries()) {
    if (count > 1) duplicateOrderIds.push(id);
    if (!truthMap.has(id)) extraOrderIds.push(id);
  }

  const truthCount = truthMap.size;
  const reportedTotalEvents = reportedRaw.length;
  const reportedUniqueOrders = reportedCounts.size;
  const coverageRate = truthCount > 0 ? matchedCount / truthCount : 1;
  const duplicateRate = reportedUniqueOrders > 0 ? (reportedTotalEvents - reportedUniqueOrders) / reportedUniqueOrders : 0;
  const valueDeltaPct = truthRevenue > 0 ? (reportedRevenue - truthRevenue) / truthRevenue : 0;

  const suspectedIssues: string[] = [];
  if (coverageRate < 0.95) {
    suspectedIssues.push(
      `Under-reporting: only ${(coverageRate * 100).toFixed(1)}% of truth orders (${matchedCount}/${truthCount}) were reported. Check webhook coverage, Safari ITP, or missing server fallback.`,
    );
  }
  if (duplicateRate > 0.02) {
    suspectedIssues.push(
      `Duplicates detected: ${(duplicateRate * 100).toFixed(1)}% duplicate rate across ${duplicateOrderIds.length} order(s). Check browser/server event_id parity and page-reload guards.`,
    );
  }
  if (extraOrderIds.length > 0) {
    suspectedIssues.push(
      `${extraOrderIds.length} reported order(s) are absent from valid new-conversion truth. Check whether subscription renewals or $0 trials leaked into Purchase events.`,
    );
  }
  if (suspectedCentsOrderIds.length > 0) {
    suspectedIssues.push(
      `Suspected 100x cents-vs-dollars bug on ${suspectedCentsOrderIds.length} matched order(s) (${suspectedCentsOrderIds.join(", ")}): reported value is ~100x Stripe major-unit value.`,
    );
  } else if (truthRevenue > 0 && reportedRevenue / truthRevenue > 80 && reportedRevenue / truthRevenue < 120) {
    suspectedIssues.push(
      `Suspected 100x cents-vs-dollars bug: reported revenue (${reportedRevenue.toFixed(2)}) is ~100x truth revenue (${truthRevenue.toFixed(2)}).`,
    );
  } else if (Math.abs(valueDeltaPct) > 0.05) {
    suspectedIssues.push(
      `Revenue mismatch: reported revenue differs from truth by ${(valueDeltaPct * 100).toFixed(1)}%.`,
    );
  }

  return {
    truthCount,
    truthRevenue: Number(truthRevenue.toFixed(2)),
    excludedTruthRenewalsOrZero,
    reportedTotalEvents,
    reportedUniqueOrders,
    reportedRevenue: Number(reportedRevenue.toFixed(2)),
    coverageRate: Number(coverageRate.toFixed(4)),
    duplicateRate: Number(duplicateRate.toFixed(4)),
    valueDeltaPct: Number(valueDeltaPct.toFixed(4)),
    missingOrderIds: missingOrderIds.sort(),
    duplicateOrderIds: duplicateOrderIds.sort(),
    extraOrderIds: extraOrderIds.sort(),
    suspectedIssues,
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const getArg = (flag: string) => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : undefined;
  };
  const truthPath = getArg("--truth");
  const reportedPath = getArg("--reported");
  if (!truthPath || !reportedPath) {
    console.error("Usage: bun check-conversion-parity.ts --truth <truth.json> --reported <reported.json>");
    process.exit(1);
  }
  const truth = JSON.parse(readFileSync(truthPath, "utf8")) as ConversionRecord[];
  const reported = JSON.parse(readFileSync(reportedPath, "utf8")) as ConversionRecord[];
  const report = reconcileConversions(truth, reported);
  console.log(JSON.stringify(report, null, 2));
  if (report.suspectedIssues.length > 0) process.exit(2);
}
