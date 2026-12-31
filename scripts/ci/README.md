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
- Real-database weights use whole-second medians from three hosted attempts
  for suites whose rounded medians are at least 4 s. Other discovered files
  get 1 s, the rounded median of the 47 measured suites below that cutoff.
  Large new specs or changes to migration costs can make those estimates drift.

Keep Jest's native `--shard` out of both full commands. It would split the
files again after the filter runs. When tuning weights, compare the union of
the shards with Jest's unsharded discovery for each lane and compare actual
hosted job timings on the same selected paths.

### Measuring real-database shard balance

Use successful GitHub-hosted Backend CI attempts for the baseline and
candidate with matching runners, PostgreSQL setup and suite selection. Record
each tested SHA and run attempt. Read `elapsedMs` from the
`BACKEND_JEST_TELEMETRY` records with `kind: "spec"` in both real-database
job logs. Use the per-suite timings to tune weights. Compare the longer of
the two job durations (start to finish, including database setup) for each
attempt.

At each tested SHA, list Jest's full real-database selection from the repo root.

```sh
pnpm --filter ./backend exec jest --runInBand --listTests --json test/prisma/ test/integrity/
```

Repeat with `SHARD=1` and `SHARD=2`, adding
`--filter=../scripts/ci/backend-database-shard.cjs` to the Jest arguments.
Compare repository-relative paths. The two shard lists must be disjoint, and
their exact union must equal the unsharded list and match across the baseline
and candidate. Check each hosted job's suite paths against its shard list.

#### Timing sample for the current weights

The archived `.times` files for baseline `6034f9b1a` contain timestamped
`PASS` lines and Jest summaries. Use Jest's printed duration when present
(5 s or more). Since the suites ran in band, use the gap from the previous
`PASS` for shorter suites. If the first suite has no duration, estimate it
as Jest's `Time` minus the span from the first to the last `PASS`. That
estimate includes startup and final reporting time. In these samples the
first suites had printed durations. For example, the first receipt recovery
run printed 107.3 s and the timestamp estimate gives 107.5 s.

Jest 30.2.0 applied both `--filter` and native `--shard` in `--listTests`.
The DB filter alone partitioned the same 64 paths before (25/39) and after
(29/35), including when the path selectors were reversed. Adding native
`--shard=1/2` to candidate DB shard 1 reduced its list from 29 paths to 15.
The baseline 25-suite shard lists only 24 passing suites in its log. Jest
discovery also includes `test/prisma/message-log-retry-families.real-db.spec.ts`,
the skipped suite with no sample. It gets the same 1 s fallback as other
unmeasured paths for assignment. The timing replay below uses zero for its
unobserved runtime and excludes job setup.

| Hosted job IDs, shard 1 / shard 2 | Observed Jest time (s) | Modeled baseline (s) | Modeled candidate (s) |
| --- | ---: | ---: | ---: |
| 164144970694 / 164144970661 | 146.4 / 153.2 | 146.2 / 153.0 | 150.5 / 148.7 |
| 164149078635 / 164149078654 | 169.9 / 177.2 | 169.7 / 177.0 | 174.8 / 171.9 |
| 164154367966 / 164154368162 | 146.5 / 224.3 | 146.3 / 223.9 | 166.7 / 203.5 |
| Sum of per-suite medians | | 146.9 / 177.9 | 155.8 / 169.0 |

Using the rounded scheduling weights for both partitions gives 137/170 s
before and 154/153 s after. Using the unrounded per-suite medians gives an
8.9 s reduction for the slower shard. The replay of individual attempts
estimates reductions of 2.5 s, 2.2 s and 20.4 s. It assumes each suite keeps
its measured duration when it moves to another shard. Confirm the effect on
job time with a hosted candidate run.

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

The frontend checks matrix runs `jest-1`, `jest-2`, and `static` with up to three
concurrent jobs. The `static` lane runs Build after the static checks using the
same checkout and install, removing the need to queue a fourth job. Build runs
after a static failure if install succeeded and the run has not been cancelled.
Any static or build failure still fails the required frontend check. Actual
starts depend on the GitHub-hosted queue and runner availability.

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
