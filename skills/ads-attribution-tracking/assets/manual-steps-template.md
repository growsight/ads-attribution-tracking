# Manual Action Checklist (Account Owner / Agency)

> Steps below cannot be executed automatically because they require Business Portfolio Admin / 2FA, agency-owned asset sharing, or UI-only verification. Complete them in order and reply with the requested IDs or confirmations.

## Meta Ads (Business Manager / Events Manager)

- [ ] **Step 1 — Confirm Pixel/Dataset Sharing (Reuse Existing Pixel)**
  - Path: `business.facebook.com` → **Business Settings** → **Data Sources** → **Datasets** → select `<Pixel Name (ID)>` → **Connected Assets** → **Add Assets**.
  - Action: Bind the new Ad Account `<act_XXXXXXXXXX>` to the shared product Dataset (do **not** create a duplicate Pixel for the same domain).
  - Agency note: If the Ad Account is owned by an agency (e.g., Bluefocus / WestWin), ask the agency admin to accept the Dataset share or assign the Pixel inside their partner portfolio.
- [ ] **Step 2 — Generate / Verify CAPI System User Token (if not already active)**
  - Path: **Business Settings** → **Users** → **System Users** → select/create `<System User>` → **Assign Assets** (Dataset: Full Control; Ad Accounts: View Performance) → **Generate Token** with `ads_read` (reporting) and/or Conversions API permission.
  - Security: Store token in your secret manager or `tap.config.ts`—never commit it to Git.
- [ ] **Step 3 — Set Standard URL Parameters on New Ads**
  - Path: **Ads Manager** → Ad level → **Tracking** → **URL Parameters**.
  - Value: `utm_source=facebook&utm_medium=paid_social&utm_campaign={{campaign.id}}&utm_term={{adset.id}}&utm_content={{ad.id}}`
  - Warning: Apply to **new ads** first. Editing live ads triggers re-review and may reset the learning phase—migrate live ads in controlled batches.
- [ ] **Step 4 — Capture Test Event Code (for Stage 3 Verification)**
  - Path: **Events Manager** → select Dataset → **Test Events** tab → copy `TESTXXXXX` code and share it with the agent.

## Google Ads

- [ ] **Step 1 — Enable Auto-Tagging**
  - Path: `ads.google.com` → **Admin** → **Account settings** → **Auto-tagging** → check *"Tag the URL that people click through from my ad"* → **Save**.
- [ ] **Step 2 — Set Account-Level Final URL Suffix**
  - Path: **Admin** → **Account settings** → **Tracking** → **Final URL suffix**.
  - Value: `utm_source=google&utm_medium=cpc&utm_campaign={campaignid}&utm_term={keyword}&utm_content={adgroupid}_{creative}`
- [ ] **Step 3 — Enable Enhanced Conversions & Link GA4**
  - Path: **Goals** → **Conversions** → **Settings** → **Enhanced conversions** → turn ON (choose **Google tag** or **API** depending on spec).
  - Path: **Tools** → **Data Manager / Linked accounts** → verify GA4 Property `<PROPERTY_ID>` is linked.
- [ ] **Step 4 — Grant API / `tap` Read or Write Access (if using `tap`)**
  - Path: **Admin** → **Access and security** → **Users** → **+** → add Service Account `<sa@project.iam.gserviceaccount.com>` as **Read only** (for auditing/reporting) or **Standard** (for conversion action / offline upload mutations).

## Confirmation Reply Template

```text
Completed:
- Meta Ad Account ID(s):
- Meta Shared Pixel/Dataset ID:
- Meta Test Event Code: TEST_____
- Google Ads Customer ID(s):
- Google Ads Conversion ID (AW-...):
- Agency-owned accounts needing partner coordination:
```
