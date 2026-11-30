# Fallback Server backend

The BabyJamJam **Fallback Server** role is portable. Covenant host observations
are historical; the manual temporary LightNode path is separately documented.
It is an API-only warm standby for the production backend and is not the
frontend deployment. The frontend keeps the stable
`https://api.babyjamjam.com` hostname while traffic ownership is changed by
the separately controlled Vercel DNS client.

Current status (2026-11-28, decision 2026-11-27, BJJ-597/BJJ-598): **LightNode is
the only production host.** It has served production since 2026-09-03 and the
return to Lightsail is cancelled. A `main` push that changes backend paths
reaches it through `deploy-lightnode` after the checks and the database-patch
wait gate pass, and only while `api.babyjamjam.com` points at LightNode. The
wait gate, when it can see the commit's Database Patches runs, waits for each
to finish and requires its `apply production database patches` job to have
succeeded (a run that succeeds with that job skipped fails the gate). When it sees none it decides from the changed files: it waits for a
run, and fails without one, if `backend/prisma/` or the patch workflow file
changed, and passes at once otherwise. A passed gate is therefore not always
proof that patches succeeded (a commit that changes only the replay script,
or a failed file comparison with no run appearing, passes unchecked).
AWS Lightsail is the standby: as of 2026-11-28 its instance is stopped and
snapshotted but not yet deleted (snapshot-only is the target state). The
failover draft is `backend/deploy/lightsail/COLD_STANDBY_FAILOVER.md`; it is
not executable until the blockers it lists are closed. The
`deploy-lightnode-standby` job and its helpers `ci/standby-decision.sh` and
`ci/newer-primary-release.sh` were removed; the sections below that describe
the passive standby release path are historical (cleanup: BJJ-604). The host
verbs `deploy-standby` and `standby-status` still exist and have no CI caller.
The failover controller runtime, installer, systemd unit source, and CLI are
implemented, but the controller is **not installed or armed** and failover stays
a manual runbook (`docs/devops-deployment-rules.md` §4.1).

## Safety boundary

- The Fallback API binds to `127.0.0.1:3101`.
- The controller binds to `127.0.0.1:3102`, receives only
  `POST /sentry/uptime-alert`, and exposes a generic `GET /health`.
- Sentry Uptime creates an outage issue; a Monitor-sourced Alert/Workflow then
  invokes an Internal Integration webhook with `event_alert.triggered`.
- There is no cron, timer, Vercel Function, hosted Redis lease, or automatic
  Fallback → AWS failback. A service restart resumes only a persisted
  `VERIFYING` incident or reconciles `DNS_COMMITTING` against live DNS; it never
  promotes a route from state alone.
- Scheduler, auto-finalizer, eFormsign document-job intake/workers, unlocked
  reconciliation, and Aligo are hard-disabled in Compose. On top of those gates,
  background work runs only on the host holding the `scheduler_lease` row
  (ADR-010); `status` prints `lease_mode=` / `lease_held=` from
  `/health/lease`.
- The Fallback runtime connects to the Production DB only and must pass the
  Production DB identity hash gate before status or release activation. The
  approved project-reference digest is kept separately from `backend.env` in
  `/opt/babyjamjam-fallback-server/approved-production-db-ref.sha256`.
- Vercel DNS changes are limited to one preflight-captured `api`/`A` record and
  one-way AWS → Fallback mutation. Ambiguous responses require manual
  reconciliation.
- The durable `DNS_COMMITTING` phase reserves the one-way DNS mutation. A
  disarm before reservation prevents the PATCH; a disarm during committing is
  refused until the live record is reconciled. Startup never promotes from
  state alone.

See the complete operator procedure in
[CONTROLLER_OPERATIONS.md](./CONTROLLER_OPERATIONS.md).

For manual temporary hosting, see [LightNode lifecycle](./LIGHTNODE_TEMPORARY_FALLBACK.md).

## Host layout

```text
/usr/local/sbin/babyjamjam-fallback-server
/usr/local/sbin/babyjamjam-failover-controller
/usr/local/libexec/babyjamjam-fallback-server/
├── bundle.manifest
├── compose.yml
└── production-db-identity.sh
/usr/local/libexec/babyjamjam-failover-controller/
├── bundle.manifest
├── config.mjs
├── fallback-status.mjs
├── main.mjs
├── operator.mjs
├── operator.sh
├── policy.mjs
├── probes.mjs
├── receiver.mjs
├── security.mjs
├── server.mjs
├── state-store.mjs
├── vercel-dns-client.mjs
├── worker.mjs
├── controller.env.tpl
└── systemd/babyjamjam-failover-controller.service
/etc/systemd/system/babyjamjam-failover-controller.service
/opt/babyjamjam-fallback-server/
├── approved-production-db-ref.sha256
├── backend.env
├── controller.env
└── state/
    ├── failover-controller-state.json
    ├── failover-controller-state.json.lock
    └── operator.lock
```

Directories are root-owned mode `0700`; executable artifacts are root-owned
mode `0750`; read-only source and manifest artifacts are root-owned mode `0640`.
`backend.env` and `controller.env` are root-owned mode `0600`, while
`approved-production-db-ref.sha256` is root-owned mode `0400`. The repository
ships the installer, controller bundle sources, systemd unit source, and CLI,
but does not install or activate them automatically. The installer generates
the protected bundle manifest on the host. Installation remains a separately
approved host operation. The Fallback Server operator's kernel-flock target is
`/opt/babyjamjam-fallback-server/state/operator.lock`; it is released when the
operator process closes its descriptor and must not be deleted manually. The
controller state store uses the lock derived from its state file,
`/opt/babyjamjam-fallback-server/state/failover-controller-state.json.lock`.
Stale controller lock recovery is automatic and quarantines only an
identity-checked stale lock; do not remove controller lock files by hand or
create an alternate lock location.

`valkey-restore` also writes `state/valkey-restore-fence` (the fence marker;
never delete it by hand, use `--reopen` or `--abort`), keeps the data it
replaced under `/opt/babyjamjam-fallback-server/valkey-replaced/<timestamp>/`
(root-owned `0700`; remove old copies by hand once a restore is accepted) and,
while a fence exists, the verified copy of the backup under
`/opt/babyjamjam-fallback-server/valkey-restore-snapshot/` (root-owned `0700`,
removed together with the marker).

## Production DB identity gate

Provision the real Production DB values directly in
`/opt/babyjamjam-fallback-server/backend.env`; never commit or print them.
Provision the separately approved project-reference SHA-256 digest in
`/opt/babyjamjam-fallback-server/approved-production-db-ref.sha256` as
`root:root` mode `0400`. The identity helper reads that fixed file and does not
trust a hash copied from `backend.env`. Run the helper and require the generic
success marker:

```bash
sudo /usr/local/libexec/babyjamjam-fallback-server/production-db-identity.sh \
  /opt/babyjamjam-fallback-server/backend.env \
  /opt/babyjamjam-fallback-server/approved-production-db-ref.sha256
```

Expected output is exactly `production_db_identity=ok`. Any other result blocks
deployment, status approval, and automatic failover.

The controller also requires the expected production image identity in its
root-owned `controller.env`: `FAILOVER_EXPECTED_IMAGE_TAG` (the approved
40-character commit tag) and `FAILOVER_EXPECTED_IMAGE_DIGEST` (the approved
`sha256:<64-hex>` digest). These expected values are configuration, not
incident state or log fields.

## Network prerequisites

The [network preflight](./NETWORK_PREFLIGHT.md) is a read-only observation,
not activation proof. Before installation, clear all of these blockers:

- an authoritative public inbound route or approved tunnel/reverse proxy with
  TLS for both the API origin and the dedicated Sentry endpoint;
- an authoritative fixed outbound IPv4 (the host currently shows a likely
  private/CGNAT path); and
- verified Node.js 20+, systemd, Docker, and Compose at the service paths.

Do not infer static IP ownership from a short-lived `ipify` observation. Keep
Aligo credentials and SMS-producing paths disabled until fixed egress is
registered and no-send authentication is proven.

`lightnode-preflight.sh` is an admission check, not a provisioning script. Run
`sudo ./lightnode-preflight.sh fresh` before approved root-only provisioning;
run `sudo ./lightnode-preflight.sh installed` after it. The former rejects all
Fallback/guard/controller files, state, Compose labels, containers, networks,
and volumes; the latter verifies exact protected ownership, modes, manifest
hashes, units, and state without printing secret material. Both report only an
egress SHA-256, never an address. `installed` is only for the staged bundle:
before `backend.env`, approvals, evidence, passive deployment, or activation.
After deployment or activation, use the Fallback operator `status` instead of
preflight.

## Runtime status and incident flow

The safe operator flow is:

1. Install/stage the immutable API and controller artifacts; keep
   `FAILOVER_CONTROLLER_ENABLED=false` and state disarmed.
2. Pass the Production DB hash, image digest, passive-gate, public TLS, and
   Sentry live-payload gates.
3. Run the [test-hostname rehearsal](./CONTROLLER_OPERATIONS.md#test-hostname-rehearsal)
   with a separately scoped Vercel record and token.
4. Obtain action-time approval and arm the controller. Automatic failover may
   only move AWS → Fallback after three AWS readiness failures, three Fallback
   successes, matching Production DB/image/passive gates, and current AWS DNS.
5. For recovery, disarm first and restore AWS manually using the
   [manual failback procedure](./CONTROLLER_OPERATIONS.md#manual-failback-and-rollback).

The current source includes a dedicated arm/disarm CLI, but that protected
interface is not installed on the host yet. Do not edit the state JSON by hand;
production arming remains blocked until the bundle and service are installed.

The protected Fallback bundle includes passive and temporary-active Compose
artifacts, the expiry guard service/timer, approval/evidence files, and active
mode/expiry/linkage state under the root-only state directory. The controller's
no-timer statement applies only to its automatic polling behavior; the separate
temporary-active expiry guard is deliberately periodic and fail-closed.

Active artifacts are `/usr/local/libexec/babyjamjam-fallback-server/compose.temporary-active.yml`,
`/etc/systemd/system/babyjamjam-fallback-temporary-active-guard.service`, and
`/etc/systemd/system/babyjamjam-fallback-temporary-active-guard.timer`. Protected
state records mode, expiry, nonce/incident/evidence linkage, and the separate
scheduler-evidence artifact; container discovery uses fixed Compose labels when
tag state is unavailable.

## Temporary Funnel active mode (manual, expiry-bound)

`deploy` remains the ordinary passive deployment path: it fixes every scheduler,
document-job, reconciliation, and message-trigger worker gate to `false` and
blanks Aligo credentials. It never activates public routing.

The separate `temporary-active` command is an exceptional, manually approved
mode for a bounded incident. It never pulls or builds an image and only starts
the already-recorded immutable passive release. Before startup it requires a
separate root-owned mode-`0400` approval artifact at
`/opt/babyjamjam-fallback-server/temporary-active-approval` with exactly:

```text
schema_version=1
incident_id=<operator supplied>
primary_scheduler_condition_ref_sha256=<operator supplied evidence hash>
image_tag=<approved immutable tag>
image_digest=<approved immutable digest>
production_db_ref_sha256=<approved production DB reference hash>
aligo_egress_ipv4_sha256=<approved egress hash>
issued_at_unix=<operator supplied issue time>
approval_nonce=<operator supplied lowercase nonce>
expires_at_unix=<operator supplied expiry>
```

Provision `/opt/babyjamjam-fallback-server/temporary-active-scheduler-evidence`
separately as a regular, non-symlink `root:root` mode-`0400` file of at most
4096 operator-supplied bytes. Its exact SHA-256 must equal the approval's
`primary_scheduler_condition_ref_sha256`; only incident ID, evidence hash, and
nonce are retained in protected active state, never evidence contents.

Root possession of the protected approval file is the authority boundary; the
file is not evidence of a separate identity. The operator validates ownership, exact release and DB-reference
identity, future expiry, and two independent current egress observations without
printing an address. It schedules a persistent root systemd expiry stop before
starting. If scheduling or any runtime check fails, it does not remain active.
It requires a minimum five-minute lead time, a maximum 48-hour approval window,
bounded clock skew, and a nonce that remains claimed after stop/restart.
Only the five explicitly named scheduler/document-job gates become `true`; the
reconciliation-unlocked and unused message-trigger-worker gates remain `false`.
`SCHEDULERS_ENABLED=true` still enables the message-trigger scheduler: duplicate
delivery is bounded by the existing DB lease/claim/provider-acceptance paths,
and the approval artifact must record the primary-scheduler incident condition.

While an approved temporary-active runtime is healthy, renew its bounded window
with `babyjamjam-fallback-server extend-temporary-active <tag> <digest>`. The
command requires a fresh approval, nonce, DB reference, release, scheduler
evidence, and egress verification. It moves the expiry forward by at most the
same 48-hour approval bound without invoking Compose or changing the running
container ID. If timer, state, guard, runtime, or image verification fails, it
restores the previous expiry timer and protected state; it never uses a
stop/restart cycle as renewal.

Replace an active release with
`babyjamjam-fallback-server replace-temporary-active <tag> <digest>`. This is
the LightNode equivalent of the Lightsail ordering: while the current API stays
healthy, the operator validates the new bounded approval, pulls the immutable
digest, verifies its revision and approved egress, and reserves the new expiry.
Only then does it force-recreate the API service and wait for DB-backed
readiness. Scheduler and document-worker gates remain active in exactly one
Compose service throughout the replacement. A failed new runtime is replaced
immediately with the recorded previous active image and its original
expiry/linkage. This minimizes interruption to the final container recreate and
health wait; it is not a two-container blue-green deployment and must not be
reported as mathematically zero downtime.

## Conditional `main` CI replacement on LightNode

`main` CI publishes one immutable backend image, then resolves exactly one
production target from the current `api.babyjamjam.com` A-record set. The
canonical A-record hash must match either the protected Lightsail identity or
the protected LightNode identity. Unknown, mixed, missing, or changed routing
fails closed before either deployment job starts. Preview targets Cloud Run and
uses the dev database. Its deployment gate checks `apply-dev`, while the `main`
gate checks `apply-production` for LightNode's production database.

To require LightNode for one approved production release, use a direct GitHub
merge commit into `main` with a custom body (`gh pr merge --merge --body-file`).
Put `Production-Deploy-Target: lightnode` on its own line as the final nonblank
line of the merge commit message. The merge queue cannot guarantee that message.
The resolver checks that the checkout's `HEAD` matches `GITHUB_SHA`, then reads
the message of that commit. With the trailer present, it emits a target only if
the current route matches the protected LightNode identity. Subsequent `main`
pushes resolve from the current route unless their own commit message opts in.

When Lightsail owns the public route, `deploy-lightsail` runs first. If it succeeds,
`deploy-lightnode-standby` connects the same way as below, but calls the
restricted `deploy-standby <sha> <digest>`. That command refuses unless the public
route hash differs from the protected LightNode identity, automation authority
is present, and the Valkey-restore fence is clear. When the operator `status` is
readable it must also show a passive host. When it is not readable, the command
hands over to the operator's own guards, which refuse an active or unknown runtime.
It then runs the operator's passive `deploy` (every scheduler/document gate false,
Aligo blank, automatic rollback to the previous image).

Before deploying, the job reads the restricted, read-only `standby-status`, which
reports `present` (healthy passive), `recorded-unhealthy` (a release is recorded
in the operator state but the container is stopped or restarting) or `none` (no
release recorded at all). `backend/deploy/fallback-server/ci/standby-decision.sh`
then decides by git ancestry:

- `none` → deploy.
- The recorded tag is an ancestor of this commit → deploy forward.
- Same tag and `present` → `superseded` (green, nothing to do).
- Same tag and `recorded-unhealthy` → deploy the same release again. This is the
  recovery path.
- The recorded tag is newer than this commit → `superseded`, whatever the health.
  If that newer standby is unhealthy it stays down, so re-run the
  `deploy-lightnode-standby` job of the commit the standby records to recover it.
- Diverged history, an unknown tag, or malformed status → the job fails.

Before that decision, the job asks the GitHub API (`ci/newer-primary-release.sh`,
newest 100 `main` push runs) whether a strict descendant of this commit already has a
successful "deploy Lightsail backend" job. If one does, a `deploy` becomes
`superseded`; a `refuse` is never overridden. An API error, a run commit missing from
the checkout, or a newer run whose Lightsail job is not listed yet fails the job red
(re-run it).

The standby therefore converges to the newest backend release that reached
Lightsail, and an older queued run can never roll it back.

Accepted risk (2026-10-31): the lookup is a snapshot. If a newer release finishes on
Lightsail after this job's lookup and that newer release's own standby job fails,
this job can still deploy the older release. Standby is then one release behind,
and the newer release's failed standby job is red; re-running it deploys forward,
because the older release is its ancestor. Production is never affected. While LightNode is
still temporary-active during a cutover drain (DNS already on Lightsail),
`deploy-lightnode-standby` fails red, because the host is not passive. That is
expected. Re-run the job after the drain.

When LightNode owns the public route, the workflow joins the tailnet as an
ephemeral `tag:ci` node and connects only as `babyjamjam-ci-deployer`. That user
must not belong to the Docker group. Its single authorized key must use
`restrict,command="/usr/local/sbin/babyjamjam-fallback-ci-ssh-dispatch"` so it
cannot open a shell, allocate a TTY, forward connections, or choose another
sudo command. The dispatcher permits only:

```text
status
replace <tag> <digest>
standby-status
deploy-standby <tag> <digest>
```

`status`/`replace` serve the live (temporary-active) LightNode. `standby-status`/
`deploy-standby` serve the passive standby while Lightsail owns the route.

The wrapper rechecks public routing, active runtime health, Production DB
identity, singleton scheduler/document-worker ownership, the immutable release,
and a root-owned opt-in authority artifact before delegating to
`replace-temporary-active`. Image preload, final API recreate, readiness, and
automatic rollback remain owned by the existing operator.

Automatic replacement is disabled until a separately approved root operation:

1. provisions the dedicated SSH user and key outside this repository;
2. writes `/opt/babyjamjam-fallback-server/automatic-deploy-authority` as
   `root:root` mode `0400` with the exact value
   `github-main-lightnode-auto-deploy-v1`;
3. writes the canonical active LightNode A-record SHA-256 to
   `/opt/babyjamjam-fallback-server/approved-public-routing.sha256` as
   `root:root` mode `0400` without printing the address;
4. runs `ci/install-ci-deployer.sh` as root;
5. configures the GitHub secrets `FALLBACK_DNS_SHA256`,
   `LIGHTSAIL_DNS_SHA256`, `LIGHTNODE_CI_HOST`,
   `LIGHTNODE_CI_SSH_PRIVATE_KEY`, `LIGHTNODE_CI_KNOWN_HOSTS`,
   `TS_OAUTH_CLIENT_ID`, and `TS_OAUTH_SECRET` plus a least-privilege Tailscale
   ACL for `tag:ci` to reach only the deployer's SSH endpoint.

Removing the opt-in authority file disables replacement at the host even if CI
credentials still exist. Do not fall back to root SSH or widen port 22 when the
ephemeral tailnet connection is unavailable.

Aligo
values are never interpolated by Compose: Docker reads them only from the
root-owned `backend.env` at active container runtime.

The runbook consumer only validates and consumes the approval; it must never
create it, provision secrets, or invent evidence. A separately approved,
root-only provisioning step creates the bundle, protected files, and approval
inputs. The approved raw IPv4 is disclosed only through the confidential Aligo
registration channel and is not placed in tickets, shell output, source, or
preflight records. First perform the exact synthetic no-send authentication
smoke. A real provider-acceptance SMS is a separate action that needs its own
explicit approval and recipient.

For stable ingress, preserve the existing public contract
`https://api.babyjamjam.com`. Caddy terminates TLS on the VPS public interface
and reverse-proxies only to loopback `127.0.0.1:3101`; the controller remains
unpublished. Both Vercel Production projects keep
`NEXT_PUBLIC_API_BASE_URL=https://api.babyjamjam.com`, so AWS failback does not
require a frontend rebuild. Tailscale Funnel is optional only for pre-cutover
validation and must be disabled after the stable hostname is healthy.

### Action-time stable API procedure

Do not change DNS until passive release, Production DB identity, Caddy config,
external egress, Aligo no-send authentication, and a protected rollback record
are all verified. Capture exactly one `api` A record with its provider ID,
current AWS value, and TTL. Require TTL 60 and current value equal the captured
AWS origin, then PATCH only that record to the approved VPS IPv4. A successful
response is insufficient: perform a fresh record list and require the current
record identity, value, type, and TTL. Vercel may replace the record ID during
the PATCH, so capture the read-after-write ID for failback while retaining the
original AWS value.

Start Caddy with a validated configuration bound only to the VPS public
interface, wait for automatic certificate issuance, and require external HTTPS,
`/health/ready`, both Production CORS origins, and a no-data service-record
route smoke before temporary-active. If any cutover check fails, reconcile live
DNS once and use the protected rollback artifact; do not issue a blind second
PATCH.

For AWS failback, follow the ordered runbook in `docs/devops-deployment-rules.md`
§4.1 ("복귀"): lower the `api` TTL, verify Lightsail with a pinned HTTPS check,
PATCH DNS back to the Lightsail IP with a read-after-write, drain, then run the
operator `stop` followed by `deploy-standby` of the same release, and confirm that
Lightsail holds the scheduler lease. **LightNode is not released after failback
(2026-10-31).** Keep Caddy, Tailscale, the CI deployer user and the Aligo
allow-list entry in place, because the standby deploy and the next failover need
them. Controller/Sentry automatic failback remains out of scope.

The backend environment is root-owned, but Docker daemon/root users can inspect
container environment metadata. This mode does not claim Docker `env_file` is a
secret-store boundary: it never logs or prints values, and a file-based
application secret mechanism requires separate application/env-contract approval.

## Fenced Valkey restore

Realtime change hints travel through a Valkey Stream, and clients resume from a
cursor. The backend proves that the stream it sees is the one the cursor came
from against the running Valkey process identity (`run_id`, `master_replid`),
which changes on every Valkey restart. A restore that keeps the process identity
(a live `RESTORE ... REPLACE`, key copies into a running server, a data volume
swapped under a running container, any write that lands during an unfenced
window) can make clients believe they missed nothing. **`valkey-restore` is
therefore the only supported way to restore Valkey data on this host.** Realtime
data alone never needs restoring: an empty, freshly started Valkey is always
safe for it (every client refetches once).

Valkey here also holds rate limits, the `agent-action-sweep` lock, the eFormsign
backfill and operation locks, and eFormsign snapshot/status data. A restore
rolls all of that back to the backup, stale locks included; restore only when
that is what you want.

```text
babyjamjam-fallback-server valkey-restore <absolute-backup-path> --confirm-fence
babyjamjam-fallback-server valkey-restore --reopen --confirm-reopen
babyjamjam-fallback-server valkey-restore --rollback <kept-copy-path> --confirm-fence
babyjamjam-fallback-server valkey-restore --abort --confirm-fence
```

The operator has no TTY prompts (it runs as root, non-interactively), so the
confirmations are explicit flags and the command refuses, before touching any
container, when they are missing. The backup is an RDB file or the multi-part
`appendonlydir` (it must contain `appendonly.aof.manifest`); other shapes are
refused. The restore ends fenced and verified; reopening is a separate, flagged
command because it is the step that exposes traffic.

1. **Preflight.** The backup path you pass is read **once**: it is copied into a
   root-owned `0700`/`0600` snapshot under
   `/opt/babyjamjam-fallback-server/valkey-restore-snapshot/`. The snapshot is
   validated and hashed, and from then on the integrity check, the throwaway
   load and the real staging all use the snapshot, never your path (replacing
   the file afterwards changes nothing). The snapshot is loaded into a throwaway,
   network-less container on a throwaway volume. Its `DBSIZE`, the realtime
   stream's `last-generated-id` (or its absence) and a hash over a sorted sample
   of persistent key names and types are recorded as the backup *fingerprint*.
   The target compose project, the `/data` volume and the current Valkey
   `run_id` are recorded.
2. **Fence.** The marker `state/valkey-restore-fence` is written first, then the
   API container is stopped (the backend's Prisma extension is the only hint
   writer, so a stopped backend is the whole writer fence) and confirmed down.
3. **Restore.** Valkey is stopped *first* (its shutdown save would overwrite a
   file staged earlier), a timestamped copy of the replaced data is kept under
   `/opt/babyjamjam-fallback-server/valkey-replaced/`, and the volume is emptied
   and staged with the backup owned by the image's `valkey` user. An **AOF**
   backup replaces `appendonlydir` as a whole. An **RDB** backup is loaded once
   with `--appendonly no`, converted with `CONFIG SET appendonly yes`, and the
   command waits for `aof_rewrite_in_progress:0` and
   `aof_last_bgrewrite_status:ok` before Valkey is started with its normal
   command. (Valkey 8 with `appendonly yes` loads only `appendonlydir` and
   ignores `dump.rdb`: copying an RDB next to an existing AOF silently serves the
   *old* data, and removing the AOF starts empty.) Before anything is loaded, the
   snapshot is re-hashed and the staged bytes in the volume are hashed again in a
   read-only container; both must equal the digest recorded in the preflight, or
   the run aborts fenced (the fingerprint alone cannot see a value-only change).
   Valkey is started by `docker start` of the same container, which is a fresh
   process.
4. **Verify.** `PING`, `role:master`, the AOF is on, the restored dataset equals
   the backup fingerprint, and `run_id` differs from the recorded one. The
   fingerprint is the real proof (any restart changes `run_id`); persistent keys,
   stream id and the sample must match exactly, `DBSIZE` may only shrink through
   expiry. A mismatch aborts and stays fenced.

Any failure or signal at any stage leaves the API stopped and the marker in
place and prints how to continue. The command is idempotent: re-running it with
the same backup from a fenced state repeats the stages (each attempt keeps its
own copy of the data it replaced, the original `run_id` is kept, an already
verified restore is a no-op); a re-run reuses the recorded snapshot (re-hashed
first), and a re-run with a different path or different bytes is refused.
`--abort --confirm-fence` stops any running API container and confirms with a
fresh listing that none is left, and only then removes the marker and the
snapshot, without starting anything; if the stop cannot be confirmed it refuses,
keeps the marker and prints the `docker stop` command. The same holds on every
unsuccessful exit after the fence was taken, including a signal during
`--reopen` after the API was started: the exit path stops the API first and only
then says "the backend stays stopped"; if it cannot confirm that, the text says
the API MAY BE RUNNING and how to stop it, and the marker stays. A second signal
during that cleanup is ignored, so the stop is never skipped. Releasing the
fence without starting the API (the reopen gate refused) goes through the same
confirmed stop.

### Rollback (inside the fence)

```text
babyjamjam-fallback-server valkey-restore --rollback <replaced-root>/<timestamp>/appendonlydir --confirm-fence
```

To go back to the data a restore replaced, use `--rollback` with the kept copy
(`.../valkey-replaced/<timestamp>/appendonlydir`, or `.../dump.rdb` when that
copy has no AOF directory). It only runs while the fence marker exists, and it is
refused otherwise (a normal restore is the path then); it accepts only an entry
directly under `valkey-replaced/<timestamp>/` (no symlinks, nothing outside the
root). The copy goes through the same snapshot, validation, throwaway
fingerprint, staging check and verification as a new backup. The marker is kept
the whole time (every start path stays refused), the new target is recorded in
it, and the run ends verified and still fenced: `--reopen --confirm-reopen` is
the only way back to serving traffic. The data the rollback replaces is kept too,
and an interrupted rollback is resumed by running the same command again.

### The fence outlasts the process

While the marker exists, `deploy`, `temporary-active`,
`replace-temporary-active`, `extend-temporary-active`, `adopt-persistent-active`,
`rollback` and the CI deployer refuse with a message naming the marker. `stop`,
`guard-expiry`, the transient expiry unit and `status` are not start paths and
keep working. Only a successful reopen or `--abort` clears it.

### Reopen

`--reopen --confirm-reopen` re-checks everything under the operator lock
immediately before starting the API: Valkey is still the verified process (same
`run_id`) and still holds the verified dataset, and the live state allows a start:

- **temporary-active:** `runtime-mode` is `temporary-active`, the expiry is later
  than now plus the readiness wait (150 s) and the expiry timer is still active;
- **persistent-active:** the protected shutdown policy holds and the shutdown
  units are masked and inactive;
- **passive:** no active mode recorded and the API container carries the passive
  gates. The container's own gates must match the mode (an expired-and-cleared
  temporary-active container is never started as passive).

In any other state the fence is released (the restore itself succeeded) but the
API is **not** started, and the message names the normal flow: a fresh approval
and `temporary-active`, or `adopt-persistent-active`. The reopen never bypasses
those approvals and never uses `compose up` (which could recreate the container
and break the preserved-ID invariant of `extend-temporary-active`): it runs
`docker start` on the recorded container, waits for readiness, then runs the
normal `status` verification. A failure after the start stops the API again and
keeps the fence.

The scheduler lease (`scheduler_lease`, Postgres) is untouched by the restore:
the stopped API gives it back on SIGTERM (or it lapses within its 90 s TTL), and
the restarted API, same holder id with a new instance id, re-acquires it on its
first renew (a stale row of the old instance is taken over after 70 s). `status`
after the reopen prints `lease_mode=`/`lease_held=`; `lease_held=true` can take
up to about 90 s to appear, and a persistent host should not be treated as
healthy until it does.

### Forbidden

Never restore realtime Valkey data by any in-place method: `RESTORE ... REPLACE`
or any key copy into a running server, replacing the files under a running
container, copying an RDB beside an existing `appendonlydir`, or writing while
the backend is up. (`DEBUG RELOAD` is off by default on Valkey 8
(`enable-debug-command no`); it stays forbidden for the same reason if it is ever
enabled.) The application's Valkey user must keep `INFO` (`@dangerous`)
permitted: without it the continuity proof fails closed and every reconnect
refetches.

The same fenced steps apply on Lightsail, which was chosen on 2026-10-31 to be the
production primary again. Until the cutover completes, LightNode is still the live
host; see `docs/devops-deployment-rules.md` §4.1 "현재 상태". A Lightsail↔LightNode cutover copies **no** Valkey data: every key
family is disposable or rebuildable (rate limits, short locks, the realtime
stream, eFormsign list snapshots), and durable state lives in Postgres. Do not
restore the other host's volume, which would only bring back stale locks. While
both hosts serve during a DNS drain, realtime hints do not cross hosts, so a
client on one host sees the other host's writes only after its next refetch.

## Related contracts

- [Controller operations](./CONTROLLER_OPERATIONS.md)
- [Sentry webhook contract](./SENTRY_HOST_FAILOVER.md)
- [Vercel DNS failover](./VERCEL_DNS_FAILOVER.md)
- [Network preflight](./NETWORK_PREFLIGHT.md)
- [Production DB helper](./production-db-identity.sh)
- [Fallback operator](./operator.sh)
- [Fenced Valkey restore behaviour tests](./operator.valkey-restore.behavior.test.sh)
