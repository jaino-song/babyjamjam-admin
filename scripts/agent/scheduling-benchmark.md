# Scheduling replay for PR #1252

**Decision.** Keep scheduling unchanged. Try three concurrent PR candidates in a controlled pilot before paying for capacity. The replay found a median improvement, but the last candidate sometimes finished later. It does not establish a spending case.

## Evidence

GitHub Actions jobs from the [PR](https://github.com/jaino-song/babyjamjam-admin/actions/runs/52716132008) and [dev](https://github.com/jaino-song/babyjamjam-admin/actions/runs/52718013497) window on 2026-12-30. The source sample covers 100 workflow runs on 14 commits, starting at 08:55:50 UTC and ending with workflow submissions through 09:24:30 UTC. The replay includes 10 PR heads and one push. Two heads with cancellations and one incomplete push were excluded as a whole. Only executed jobs count. The same 284 jobs, including one failure, consumed 38,400 recorded job-seconds in every scenario. The measured peak for this subset was 20 concurrent Linux jobs. That is not a provider quota.

| Linux slots | PR limit | Median seconds | P90 seconds | All done in seconds |
| ---: | ---: | ---: | ---: | ---: |
| 12 | unlimited | 1728 | 2147 | 3282 |
| 12 | 3 | 1516 | 2042 | 3273 |
| 16 | unlimited | 1047 | 1391 | 2526 |
| 16 | 3 | 944 | 1307 | 2687 |
| 20 | unlimited | 904 | 1140 | 2182 |
| 20 | 3 | 790 | 995 | 2335 |
| 20 | 2 | 775 | 1259 | 2643 |

At 20 slots a three-PR limit cut the median by 114 seconds and P90 by 145 seconds. The batch took 153 seconds longer. Limiting it to two PRs worsened P90 relative to unrestricted scheduling.

In ten additional 20-slot runs, each PR took a turn as the preferred candidate. Prioritize its ready jobs over all others without interrupting running jobs. Median savings for the preferred PR were 486.5 seconds. Another candidate could lose up to 464 seconds. Readiness was simulated, not inferred from a GitHub approval. Avoid unconditional priority.

## Replay method

1. Group the job trace by commit and workflow run. Retain original workflow submission offsets, including the push. Measure each job from start to completion. Ignore unexecuted skipped jobs. Keep desktop Windows jobs independent of Linux capacity.
2. Advance in one-second ticks. Admit PR heads in arrival order up to the limit, holding a slot until that head finishes. Pushes bypass PR admission. Retain all time spent waiting to submit. Queue jobs when admitted, submitted and unblocked. Use FIFO by ready time then job ID. Jobs run to completion without preemption.
3. Within each run, classification precedes application lanes. Aggregate checks wait for their corresponding units, database shards and application checks. Auth and advisory browser jobs remain independent after classification. Backend full-flow precedes the four follow-up jobs. Preserve all job outcomes. No test, shard, workflow, approval or audit is removed.
4. Measure from original submission to last job per head. Report the median and nearest-rank P90 over those eleven heads. The batch clock starts with the first submission. These are simulations. They omit unrelated repository load, variable setup time and GitHub scheduling internals. A failed workflow stays failed.

For a live pilot, alternate normal and coordinated agent submissions on comparable batches. Measure time **before** admission through the last check, P90, slowest head, job-seconds and failure rate. Keep the same required checks, SHA checks, independent reviews and both merge audits. Do not cancel the final candidate, reuse another commit’s CI, or add paid runners as part of this experiment.
