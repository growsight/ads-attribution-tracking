# ads-attribution-tracking

An agent-native Skill for **Meta Ads**, **Google Ads**, and extensible paid channels (**TikTok Ads**, **X Ads**) that equips AI coding agents (OpenAI Codex, Claude Code, and Agent Skills-compatible hosts) to independently **audit, design, configure, hand off, verify, and troubleshoot** end-to-end ad attribution and conversion tracking.

Built by [Growsight](https://github.com/growsight) and designed to work seamlessly with [`growsight/tap`](https://github.com/growsight/tap) for credential-isolated API execution—while degrading gracefully to official MCPs, direct REST APIs, browser automation, or step-by-step manual checklists when API write access is unavailable.

## What the Skill Covers

- **Attribution Mechanics**: Platform attribution logic, click/view windows, user matching (EMQ, Enhanced Conversions, `gclid`/`gbraid`/`wbraid`, `_fbp`/`_fbc`).
- **Full-Funnel Identity Stitching**: Ad click → landing page → signup → product usage → **Stripe real paid conversion** (with subscription renewals separated from new conversions).
- **Conversion Feedback Loops**: Meta Pixel + CAPI, Google Tag (gtag/GTM) + Enhanced Conversions + Offline Conversion Import, server-side webhook forwarding, and deterministic `event_id` / `order_id` deduplication.
- **Data Quality & Diagnostics**: Automated codebase/site tag auditing, payload/hash validation, Stripe-vs-platform parity reconciliation, under-reporting and duplicate detection.
- **Zero-Attribution-Experience Dev Handoff**: Generates complete engineering specs with field definitions, runnable code snippets, and acceptance tests for anything requiring code changes.

## Install

### OpenAI Codex

```bash
git clone https://github.com/growsight/ads-attribution-tracking.git ~/.agents/repos/ads-attribution-tracking
mkdir -p ~/.agents/skills
ln -s ~/.agents/repos/ads-attribution-tracking/skills/ads-attribution-tracking ~/.agents/skills/ads-attribution-tracking
```

### Claude Code

```bash
git clone https://github.com/growsight/ads-attribution-tracking.git ~/.claude/repos/ads-attribution-tracking
mkdir -p ~/.claude/skills
ln -s ~/.claude/repos/ads-attribution-tracking/skills/ads-attribution-tracking ~/.claude/skills/ads-attribution-tracking
```

### Optional: Pair with `growsight/tap` (Recommended)

Install [`growsight/tap`](https://github.com/growsight/tap) so your agent can inspect and configure Meta Graph (`meta/graph`), Google Ads (`google/ads`), GA4 (`google/analytics`), and PostHog (`posthog`) without ever seeing raw tokens or app secrets.

## Example Prompts

- *"Help me set up ad attribution for a new Meta Ads account on this repo."*
- *"Audit our current Meta and Google Ads tracking, tell me what can be reused, what I must click manually, and write a dev spec for the Stripe server-side conversion loop."*
- *"Our Meta CAPI Purchase count is 35% higher than Stripe paid orders—diagnose deduplication and missing fields."*
- *"Extend our attribution setup to support TikTok Ads."*

## Scripts & Tests

Bundled verification scripts run with [Bun](https://bun.sh) (zero external runtime dependencies):

```bash
bun test
```

## License

MIT — Copyright (c) 2026 STACK CRAFT LLC (Growsight).
