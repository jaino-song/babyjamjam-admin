# Post-merge CI watch

Run this on a Unix host with Node.js 20 and an authenticated GitHub CLI. Keep
both executables available after the worktree is removed. Start after an
approved PR has merged into `dev` and the required local verification has
finished. Supply the full lowercase merge SHA, the target branch `dev`, and
the complete list of expected push workflow names. Quote each name that
contains spaces. Names are case-sensitive and match the workflow run name
returned by GitHub.

```sh
node scripts/agent/watch.mjs start OWNER/REPO PR MERGE_SHA dev 'First workflow' 'Second workflow'
node scripts/agent/watch.mjs status MERGE_SHA
node scripts/agent/watch.mjs status
```

The examples use placeholders. Replace the workflow names with the complete
list for this merge, including any push workflows that the operator expects
for the changed paths. The observer has no workflow defaults and does not
infer the list from GitHub or the checkout.

`start` checks the PR through `gh api` for the exact repository, PR number,
merged flag, base branch, and `merge_commit_sha`. It prints a pending JSON
receipt with its path and a copyable `statusCommand`, then returns. Exit 0 from
`start` confirms that the observer was launched or an identical watch was
already running. A checked-out repository is unnecessary for the printed
status command. A `status` request without a SHA selects the most recently
started watch across all SHAs on the host.

## Receipts and outcomes

The detached process runs a private copy of `watch.mjs` outside the checkout,
with an atomically updated JSON receipt under
`~/.local/state/bjj-agent-ci/MERGE_SHA/ATTEMPT/`. The state directory is private
to the current user. Each attempt retains its receipt and script after exit.
The detached process starts in the attempt directory with `NODE_OPTIONS`
removed from its environment so it can run independently of checkout preloads.
An identical live watch for the SHA is reused. A conflicting live watch for
the same SHA makes `start` exit nonzero. Run the original `start` command again
to revalidate and retry a stale or terminal watch in a new attempt.

| State | `status` exit | Meaning |
| --- | --- | --- |
| `success` | 0 | Before the deadline, two consecutive, complete polls found every expected name and the same set of matching runs and run attempts, all completed with a `success` conclusion. |
| `failed` | 1 | At least one run completed with a non-success conclusion other than cancellation. Inspect `failedRuns` for its conclusion and link. |
| `cancelled` | 1 | A matching run was cancelled. Inspect `cancelledRuns`. When a poll also finds a failure, the state is `failed` and both lists remain available. |
| `pending` | 2 | The observer is still running or starting. |
| `incomplete` | 2 | The deadline, request budget, or retry limit expired, the listing could not be verified, or the observer could not launch. |
| `stale` | 2 | A pending receipt exceeded its startup grace or heartbeat grace, its process disappeared, or its deadline passed before the observer wrote a final result. |

A missing receipt or invalid request also exits 2. Receipts show
`missingWorkflows`, which records expected names absent from the latest scan
or still unconfirmed in a partial scan. The observer checks every returned
`push` run on the exact SHA and branch across all pages, including duplicate
workflow names and names outside the expected list. A cancelled run is a
terminal outcome even if another run with the same workflow name succeeded.
The receipt represents the observation window through the terminal poll.
GitHub may create new runs or reruns after that window.

## Limits and local behavior

- The PR confirmation uses one GET with a 10-second timeout. The observer uses
  a 45-minute deadline, at most 180 scan attempts, and at most 240 GitHub CLI
  requests. Each request is capped at 10 seconds or the remaining deadline
  and 8 MiB of output.
- The observer requests 100 runs per page and uses at most 10 pages per scan.
  A reported count at or above 1,000 is incomplete because GitHub caps
  filtered listings there. Changing totals, duplicate IDs across pages,
  missing pages, disappearing matching runs, and older attempts interrupt
  the success sequence.
- Complete scans are 15 seconds apart after each scan finishes. A discovery
  error retries from page one after 5 and then 10 seconds. A third consecutive
  error ends the watch as incomplete. Any error resets the success sequence.
- The startup grace is 30 seconds. A pending observer with a recorded PID
  is stale after two minutes without a heartbeat or when the PID disappears.
  The observer can finish writing its terminal receipt at the deadline.
- The only network calls are read-only GitHub.com GETs using the caller's
  existing GitHub CLI authentication. Receipts omit raw command output and
  use canonical GitHub run links. A non-success terminal receipt may trigger
  a local `notify-send` call if a Unix desktop session bus is available. The
  call is best-effort and has a three-second timeout.
- The watch reports post-merge observations. Existing merge checks and
  deployment gates retain their authority. A host shutdown or process
  supervisor that terminates detached processes can interrupt the observer.
