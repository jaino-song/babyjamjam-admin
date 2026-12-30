# Preview outbound delivery

Before deploying Preview, create Secret Manager secrets named
`SMS_RECIPIENT_ALLOWLIST` and `EMAIL_RECIPIENT_ALLOWLIST`. Add enabled versions
and grant the Preview runtime service account access. Enter only approved QA
contacts in the comma-separated lists. The manifest uses the latest version of
each secret. Deploy a new Preview revision after changing either list so new
instances receive the intended values.

Preview enforces both lists and blocks all recipients on a channel if its list
has no entries. An explicit list also restricts its channel in other
environments. Keep the list variables unset wherever the existing unrestricted
delivery behaviour is needed. The empty placeholders in the env templates
describe the keys and would restrict delivery if copied into a runtime env file.

If a list is wrong, restore the previous approved value as a new secret
version and redeploy. For an emergency rollback, stop Preview traffic before
restoring a revision that predates allowlist enforcement.

## Staging database patches

The Cloud Run Preview backend uses the shared dev Supabase database. `apply-dev`
patches its schema on matching `preview` and `dev` pushes. For a manual staging
patch, explicitly select `target=dev` in **Database Patches**. The default
`target=preview` runs `apply-preview` against the separate `PREVIEW_DATABASE_URL`
database, which the Preview backend no longer uses.

## Checking scheduled jobs on staging

Preview runs with `SCHEDULERS_ENABLED=false` and `SCHEDULER_LEASE_MODE=off`.
The disabled scheduler setting takes precedence, so `GET /health/lease` shows
`mode: standby` and `held: false`. There is no Cloud Scheduler or general
run-now endpoint. Keep the deployed Preview revision in standby.

### Check the holiday sync manually

The 04:00 KST holiday cron does not run on Preview. With a Preview branch-manager
session, use **지금 동기화** in holiday settings or send the authenticated
`POST /branches/:branchId/holidays/sync` to the Preview backend with the active
branch ID and no body. The backend needs `DATA_GO_KR_SERVICE_KEY` (already
referenced by the Preview manifest). Check both year results in the response.
The endpoint returns HTTP 200 even if both years failed and limits attempts to
one per five minutes per process.

The branch path authorizes the caller. The public calendar and its change
events are database-wide and go to whichever database the receiving backend
uses (dev on Preview). Run this with authorization for that shared calendar
write. It bypasses the scheduler lease and sends no SMS, email or eformsign
requests. The manual and scheduled paths serialize their calendar writes with
the same PostgreSQL advisory lock. The separate holiday review cron remains
disabled on Preview.

### Run the real timers only in an approved whole-database window

The timers scan system-wide queues and can claim work, change statuses, write
notifications and delete records or storage objects even with delivery blocked.
There is no safe way to run the sweeps below on the shared dev database under
the normal `개발QA점`-only QA scope. A separately authorized whole-database
check can use the ordinary backend entry point for one temporary process.

1. Identify every backend pointed at dev. Stop or drain other scheduler-enabled
   processes and keep them disabled until the check ends. This includes local
   backends in `off` mode, which can run jobs without appearing in the lease
   table. Keep the deployed Preview backend in standby. Use verified dev
   `DATABASE_URL`, `DIRECT_URL` and any required dev storage configuration.
2. Build with `pnpm --dir backend build`. In the scheduler process, block vendor
   egress for Aligo, mail and eformsign, and use only approved staging upstreams
   or stubs for any other external dependencies. The SMS and email allowlists
   only govern recipients. eformsign calls without recipient delivery and
   provider reads are outside that check. Disable browser push as shown below.
   Use allowlist values with zero entries so no physical SMS or email recipient
   is eligible. A blocked attempt can still consume or update a queue row.
   Set `E2E_VENDOR_STUBS=1` on this development process when a fixture needs
   simulated Aligo, eformsign API or Gemini responses. Keep the egress controls
   in place for provider paths outside those stubs.
   Keep `EFORMSIGN_RECONCILE_ENABLED=false` unless you intend to exercise the
   eformsign document reconciliation sweep. To exercise it, supply the required
   eformsign configuration and leave the flag unset or set it to `true`.

   ```sh
   NODE_ENV=development \
   APP_HOST=127.0.0.1 APP_PORT=3001 \
   SCHEDULERS_ENABLED=true SCHEDULER_LEASE_MODE=required \
   PRODUCTION_DEPLOYMENT_PROVIDER=none \
   SCHEDULER_LEASE_HOLDER_ID="staging-check-$(node -p 'require("node:crypto").randomUUID()')" \
   OUTBOUND_ALLOWLIST_REQUIRED=true \
   SMS_RECIPIENT_ALLOWLIST='' EMAIL_RECIPIENT_ALLOWLIST='' \
   PWA_NOTIFICATIONS_ENABLED=false \
   EFORMSIGN_RECONCILE_ENABLED=false \
   pnpm --dir backend start
   ```

3. Check `GET http://127.0.0.1:3001/health/lease` for `mode: required`,
   `eligible: true`, `held: true` and the generated holder ID. `required` uses
   the dev DB's `background-owner` lease. If a different holder owns it, stop
   the test process and resolve ownership without editing the lease row.
   Wait for the scheduled tick and verify the expected outcome in the authorized
   fixture. Stop the process gracefully so it releases the lease, then restore
   any local backends that were paused.

| Job | Cadence | What it exercises and can send |
| --- | --- | --- |
| Message trigger dispatch | Every minute | Sends due SMS. |
| Message retry and SMS history reconciliation | Every minute | Retries SMS and looks up Aligo history. |
| SMS carrier results | Every 5 minutes | Looks up Aligo status and updates logs. Requires a configured Aligo adapter or stub. |
| Message automation intent reconciliation | Every 5 minutes | Repairs pending intents and can queue SMS for dispatch. |
| Client due date sync | Hourly, on the hour KST | Copies eligible due dates to start dates. No direct sends. |
| Service-record link reconciliation | Every 5 minutes | Repairs missing link jobs and can queue SMS for dispatch. |
| Service-record auto-finalization | Every minute | Runs under the scheduler lease. Cases with a client completion latch become eligible when their caregiver links expire at 00:00 KST after the completion day. Can queue eformsign work and downstream link SMS. |
| Contract auto-finalization | 17:00 KST | Requires `CONTRACT_AUTO_FINALIZE_ENABLED=true`, `CONTRACT_AUTO_FINALIZE_SINCE=YYYY-MM-DD` with an approved cutoff (unset or blank means `2026-12-26` under `NODE_ENV=production`), and `EFORMSIGN_DOCUMENT_JOBS_ACCEPTING_ENABLED=true`. Queues eformsign finalization and can notify branch users on retry exhaustion (email and Web Push when enabled). |
| eformsign document worker | Every 5 seconds | Requires `EFORMSIGN_DOCUMENT_JOBS_WORKER_ENABLED=true`. Processes provider operations including document sends and finalization, which may send SMS or email through eformsign. |
| eformsign document reconciliation | Every 6 hours starting at 00:00 KST | Reads eformsign and reconciles local state. When `EFORMSIGN_RECONCILE_ENABLED` is unset or empty and all required eformsign settings are present, the sweep is enabled by default. Set `EFORMSIGN_RECONCILE_ENABLED=false` to disable it explicitly. The sweep requires a `VALKEY_URL` lock, or `EFORMSIGN_RECONCILE_ALLOW_UNLOCKED=true` when a single scheduler replica is guaranteed. |
| eformsign webhook ledger purge | 03:30 KST | Deletes expired ledger rows. No direct sends. |
| Auth email outbox | Every 5 seconds | Sends verification and password-reset email. |
| PWA daily digest | 09:00 KST | Writes in-app notifications, with email via `NOTIFICATION_EMAIL_ENABLED=true` and Web Push via `PWA_NOTIFICATIONS_ENABLED=true` when configured. |
| Notification cleanup | 02:00 KST | Deletes old notifications across active branches. No sends. |
| Receipt-link cleanup | 04:30 KST | Deletes expired link tokens and orphaned storage objects. No sends. |
| Call extraction retry | Every 10 minutes | Reprocesses failed or stuck calls and can call the configured extraction model. No direct SMS, email or eformsign sends. |
| Holiday sync | 04:00 KST | Fetches KASI and updates the shared calendar. The manual route above exercises the same sync. |
| Holiday review processor | Every 5 minutes | Processes calendar change events and writes review items across affected branches. No direct sends. |
| Agent session/task cleanup | Hourly | Purges expired task payloads and sessions. No sends. |
| Agent uncertain-action reconciliation | Every 5 minutes | Reconciles recorded effects through the action's capability. Requires the `VALKEY_URL` sweep lock. |
| Agent terminal-result repair | Every 5 minutes | Persists missing result parts. No sends. |
| Agent action expiry | Every minute | Expires pending actions. Requires the `VALKEY_URL` sweep lock. |

Authenticated record operations can check individual QA fixtures. Use the
recipient protection above for any send or retry. These routes leave the
scheduler in standby and do not exercise its sweep:

- `POST /message-trigger-jobs/:id/resend`, `POST /message-logs/:id/retry` and
  `POST /message-logs/:id/reconcile` act on one SMS job or log.
- `POST /eformsign-docs/jobs/:jobId/retry` and
  `POST /admin/service-records/revisions/:revisionId/documents/:documentStateId/retry`
  recover individual document items and can leave work queued for a worker.
- `POST /ai/actions/:id/reconcile` reconciles one action.

The `internal/eformsign-backup` endpoints handle backup records and files.

`pnpm --dir backend e2e:message-automation-cron` is the existing isolated
regression harness for message dispatch, retry, intents, due date, link and
carrier ticks. It creates, migrates, seeds and drops a disposable local
PostgreSQL database with vendor stubs. Use it only with its disposable DB.
The service-record repair script requeues existing jobs and the eformsign
backfill script imports history. Neither is a staging scheduler runner.
