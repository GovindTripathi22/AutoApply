# AutoApply — Audit Fixes Summary

This document summarizes the reliability, security, and maintainability fixes completed across the AutoApply codebase.

## 1. Playwright Form Verification (`packages/core/src/apply/playwrightRunner.ts`)
- **Problem**: Failed file uploads, text fills, selects, comboboxes, checkboxes, and radio actions were caught with `.catch(() => {})` and still recorded in `filledFields`, risking submitting an application without a resume or required consent.
- **Fix**:
  - Added post-action DOM verification helpers (`verifyFileInputHasFiles`, `verifyInputValue`, `verifyCheckboxOrRadioChecked`).
  - Failed resume uploads (or `input.files.length === 0`) now escalate immediately to `needs_human` via `pendingQuestion` and are never recorded as uploaded.
  - Failed required text/select/combobox/radio fields and unchecked consent checkboxes escalate to `needs_human` and are never recorded in `filledFields`.
  - Optional field errors are logged via the structured logger and skipped cleanly without false positives.
- **Tests**: `packages/core/src/__tests__/playwright_runner_verification.test.ts`.

## 2. Chromium / Chrome / Edge Detection (`packages/connectors/src/browserLauncher.ts`)
- **Problem**: `detectChromiumAvailability()` could misreport bundled vs system Chrome/Edge or miss binaries installed on `PATH` or `/opt/google/chrome/chrome`, causing `/api/health` and `npm run doctor` to report Chromium missing when Chrome was usable.
- **Fix**:
  - Separated bundled Chromium resolution (`resolveBundledChromiumPath`) from system Chrome/Edge detection (`resolveSystemBrowserCandidate`).
  - Added `PATH` lookup (`findExecutableOnPath`) and additional standard install locations (`/opt/google/chrome/chrome`, `/usr/bin/microsoft-edge-stable`, `/snap/bin/chromium`).
  - Returns the accurate `channel` (`'bundled' | 'chrome' | 'msedge'`) for health checks and `npm run doctor`.

## 3. Google OAuth Client Fallback Removed (`src/lib/googleWorkspaceAuth.ts`)
- **Problem**: `oAuthClientId` fell back to the repository's `firebase-applet-config.json` client ID when `VITE_GOOGLE_CLIENT_ID` was unset.
- **Fix**: Removed the fallback to `firebaseConfig.oAuthClientId`; `isGoogleWorkspaceConfigured()` now requires an explicit `VITE_GOOGLE_CLIENT_ID` environment variable and displays a clear configuration hint when unset.

## 4. Drizzle Migration Generator (`npm run db:generate`)
- **Problem**: `packages/core/src/db/migrations/meta/` lacked the baseline Drizzle snapshot JSON, causing `npm run db:generate` to regenerate all 26 existing tables from scratch.
- **Fix**: Added the baseline Drizzle snapshot in `packages/core/src/db/migrations/meta/` aligned with `_journal.json`, so `npm run db:generate` cleanly diffs only new schema changes.

## 5. Package Metadata (`package.json`)
- Renamed package from `"react-example"` to `"autoapply"`.

## 6. Previously Verified Audit Hardening
- Strict TypeScript (`npm run typecheck:strict`), production code splitting (`vite build`), `.env` placeholder filtering, `PORT`/`HOST`/`DATA_DIR` support, owner setup code enforcement, single-owner lock, cookie session + `TRUST_PROXY` rate limiting, 404/400 API status handling, Autopilot Start/Pause/Stop control card, count queries, schema version reporting, per-key settings repair, scheduler overlap guard, and log rotation.

## 7. Founder Outreach Sequence Feature
- Added migration `0009_outreach_sequences.sql` (`outreach_contacts`, `outreach_sequences`, `outreach_touches` with atomic `idempotency_key` and partial unique index enforcing 1 active sequence per company).
- Implemented 4-step founder sequence: (1) Work at a Startup short note respecting runtime `maxlength`, (2) LinkedIn invite to CTO/CEO (200-char default / 300-char Premium, assisted by default with separate typed-confirmation `linkedinAutoSend` opt-in), (3) verified public-only email (never guessed, respects `robots.txt` and `urlGuard`), and (4) single follow-up 4–5 days later in UTC working hours on the unused channel.
- Enforced vault-grounded drafting (`truthfulnessGuard.ts` + template-token & URL checks), daily/weekly channel caps, 90–240s browser pacing, crash recovery (`sending` → `needs_human`), immediate stop on reply/bounce/opt-out/kill-switch, and added UI controls inside **Founder Outreach → Outreach Sequences**.
- **Tests**: `packages/core/src/__tests__/outreach_sequences.test.ts`.

