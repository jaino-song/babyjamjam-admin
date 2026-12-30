# Reading a failed PR check

Start with the failed job and step on the original commit. A later green commit
can include a fix. A green rerun of the same step on unchanged code is evidence
of an intermittent outcome, but it can also reflect runner load, network
recovery or a changed external service. Keep cancellations and checks that
never ran separate. See [CI routing](../../docs/ci/bjj-486-routing.md) for
how to tell whether an application actually ran.

## Backend Jest shards

Backend test selection reuses the impact job's full-history checkout. After
validating and uploading routing, the job resolves scope for selected backend
PRs using the protected base helper. It emits full scope on non-PR backend runs,
including merge queues. The shard jobs require successful scope, and the
required check verifies the scope outcome and the results of the selected jobs.

Full backend CI uses two unit jobs and two real-database jobs. Each Jest
filter partitions the paths Jest discovers with that job's existing selectors.
The filter assigns the heaviest file first to the shard with the lowest total
weight. Ties use the backend-relative path and the lowest shard number. This
also assigns new and renamed files automatically.

- Unit weights start at 8 per file for startup and module loading. Each KiB of
  source adds one point, up to 24 extra points. File size is a proxy. Imports,
  fixture setup and compute-heavy tests can make actual runtimes differ.
- Real-database weights approximate seconds from Backend CI runs 52024453194,
  52025557119, 52019553920 and 52019589270. The phone-identity replay gets 240,
  receipt recovery gets 110 and service-record-link recovery gets 34. Other
  discovered files get 3 each. Large new specs or changes to migration costs
  can make those estimates drift.

Keep Jest's native `--shard` out of both full commands. It would split the
files again after the filter runs. When tuning weights, compare the union of
the shards with Jest's unsharded discovery for each lane and compare actual
hosted job timings on the same selected paths.

## Shallow PR checkouts

Backend unit and real-database shards, backend auth E2E, all four backend
full-flow jobs, Shared Contracts, Playwright and standalone Mobile Unit set
Git's HTTP low-speed guard on the checkout step. Git aborts transfers that
stay below 1,024 bytes per second for 20 seconds, and the pinned checkout
action can retry the fetch. Total checkout time can exceed 20 seconds.

## PR runner scheduling

The backend full-flow harness is eligible immediately. Message automation cron,
call inbox and both baby-record message-groups jobs wait for that harness to
finish. All four can run independently after success or failure of the harness
and skip when the workflow is cancelled. Deferring the two matrix entries frees
two additional early runner slots.

The frontend checks matrix runs up to three jobs concurrently with lanes
`jest-1`, `jest-2`, and `static`. The `static` lane shares checkout, tooling
setup, and dependency installation between static checks and Build, so Build
uses the same runner slot. The combined lane has a 30-minute timeout. Build
runs even after a static check fails, provided dependency installation
succeeded and the workflow has not been cancelled. Actual starts depend on
the GitHub-hosted queue and runner availability.

## Good tests that caught mistakes

These cases have a failure and a corresponding fix. Preserve the behavior
when consolidating tests. The first three entries link the original job and
a subsequent successful run on the PR.

| Test | What failed | Evidence |
| --- | --- | --- |
| [SMS retry race](../../backend/test/integrity/sms/sms-readdressed-retry.real-db.spec.ts) | Manual and automatic retries can compete for one source. The two current cases force the opposite branch-lock orders and check which contender wins. Run them with PostgreSQL. | [#1083 failure](https://github.com/jaino-song/babyjamjam-admin/actions/runs/47048219909/job/144053429043) · [claim fix](https://github.com/jaino-song/babyjamjam-admin/commit/83e38f773) · [green](https://github.com/jaino-song/babyjamjam-admin/actions/runs/47053344926) |
| [Raw-error intake](../../packages/shared/scripts/raw-error-intake-gate.test.mjs) | The current-tree check found session-cut reconciliation missing from the inventory. | [#1113 failure](https://github.com/jaino-song/babyjamjam-admin/actions/runs/49518743415/job/152452269108) · [inventory fix](https://github.com/jaino-song/babyjamjam-admin/commit/2c2aed417) · [green](https://github.com/jaino-song/babyjamjam-admin/actions/runs/49530723104) |
| [Frozen deployment blocks](impact-workflow.test.mjs) | The byte comparison caught an unintended edit to the protected backend deployment workflow. | [#1007 failure](https://github.com/jaino-song/babyjamjam-admin/actions/runs/45951212020/job/140347342513) · [restoration](https://github.com/jaino-song/babyjamjam-admin/commit/4fff7f3fe) · [green](https://github.com/jaino-song/babyjamjam-admin/actions/runs/45952043811) |
| [Contract completion date](../../frontend/src/app/%28protected%29/contracts/page.test.tsx) | A partial record must use the latest locked visit regardless of ordering. Legacy assignments without a case still count. A full date field must retain its written calendar day. | Local failures and passing reruns on 2026-12-22 UTC · [prefill fix and three cases](https://github.com/jaino-song/babyjamjam-admin/commit/dd633e0a1) |

For elapsed time, group workflows by PR and tested revision. Measure from
the earliest workflow creation through the last required check, then through
the last workflow. Compare revisions with the same selected jobs. A faster
unit job can leave both times unchanged when another job finishes last.

## Comparing frontend Jest and backend auth E2E

Use the same PR head for every attempt in a measurement set. Rerun all
selected workflows together and wait for the last one to finish before
starting another set. Record the head SHA, attempt links and failures.
Measure from the earliest workflow creation (rerun start for retries) to
the last workflow completion, including queues. Compare like-for-like
workflow and test selections.

For frontend Jest, compare the slowest shard and the total number of
suites across shards. For backend auth E2E, check both tenant isolation
modes and the real auth, deterministic runtime and conversation task
suite counts. Report queue delays separately from execution time and
sum runner time across jobs to make parallelism costs visible.

### Measuring runner queues

For each full PR attempt, record the creation, start and completion times of
every selected job. Report the longest creation-to-start delay, total runner
seconds and the last workflow to finish. A matrix limit can hold a created
job even when a hosted runner is available. Record the number of jobs and
compare the same checks, since sharing a runner can remove a queue entry.
Include dependency delays in end-to-end time and keep them out of job wait
time. Run attempts sequentially so they do not compete with each other.
