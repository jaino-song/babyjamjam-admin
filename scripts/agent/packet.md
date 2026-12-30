# PR merge audit packet

Use Node 20, Git and an already authenticated `gh` on GitHub.com. The helper
reads the open PR, its live base, both branch-protection sources, and CI for
its exact head SHA. The operator or reviewer still owns the merge decision and
applies all existing required checks, approvals, and review procedures.

Run from the candidate worktree with a clean index, worktree and submodules.
Both PR commits and their history must already be available locally. Use a
trusted, operator-reviewed copy of this helper and its `aggregate-gate.mjs`
import. If the candidate changes either script, run the trusted copy by
absolute path from the candidate worktree.

```sh
node scripts/agent/packet.mjs OWNER/REPO PR /private/path/ledger.json /private/path/packet.json
node scripts/agent/packet.mjs OWNER/REPO PR /private/path/ledger.json /private/path/packet.json --final
```

The first command exits 0 after publishing `mode: "provisional", ready: false`.
It records blockers in `ci.issues` and is suitable while CI or reviews are in
progress. A provisional packet always has `ready: false`, even when all the
available checks have passed. `--final` captures fresh evidence and publishes
`mode: "final", ready: true` only when the evidence is complete, successful and
consistent. `ready` describes readiness for independent audit. It confers no
approval and has no effect on GitHub.

## Operator ledger

Create a version 1 JSON ledger for one exact candidate. This example has
placeholder SHAs, provider identity and receipt references. Fill them from
the actual contract and candidate. The expected workflows in the example
correspond to a change outside the path-scoped gates. For other changes, add
the workflow names selected by `requiredGatesForFiles` and any additional
workflows expected under the operator's contract.

```json
{
  "version": 1,
  "repository": "OWNER/REPO",
  "pr": 42,
  "baseRef": "dev",
  "baseSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "headSha": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "mergeBase": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "units": [
    {
      "id": "packet",
      "commits": ["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
      "round": 2,
      "verdict": "PASS",
      "reviewEvidence": "Operator receipt for independent round 2 review of the listed commit",
      "deferred": [],
      "unproven": ["Production rollout has not yet happened"]
    }
  ],
  "sharedPaths": [],
  "approval": {
    "summary": "Operator approved the listed implementation scope",
    "evidence": "Approval receipt reference"
  },
  "contract": {
    "summary": "The PR is limited to preparation of merge audit evidence",
    "evidence": "Approved issue and review contract reference"
  },
  "verification": [
    {
      "headSha": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "command": "node --test scripts/agent/packet.test.mjs",
      "result": "passed",
      "evidence": "Exact candidate verification receipt reference"
    }
  ],
  "rollout": {
    "summary": "Operator runs the helper in a clean candidate checkout",
    "evidence": "Operator rollout record reference"
  },
  "rollback": {
    "summary": "Operator stops using the helper and can revert its introducing commit",
    "evidence": "Rollback procedure reference"
  },
  "expectedWorkflows": [
    "Backend CI",
    "Frontend CI",
    "Mobile CI",
    "Frontend Playwright Auth Lifecycle",
    "Security Review"
  ],
  "requiredChecks": [
    { "context": "backend · type-check · lint · test", "appId": 15368 },
    { "context": "external verification", "appId": null }
  ]
}
```

- Assign each non-merge commit between the local merge base and candidate head
  to exactly one unit. The packet records merge commits and the whole net diff
  separately, including changes made by merge resolution. It computes unit
  paths locally. A rename contributes its old and new paths.
- Provide each unit's review round, copied verdict, reviewer evidence reference,
  and explicit `deferred` and `unproven` arrays. Use empty arrays when that is
  the recorded outcome. Allowed verdicts are `PASS`, `FAIL`, `BLOCKED`,
  `INCONCLUSIVE` and `PENDING`. A final packet requires recorded `PASS` verdicts
  and `passed` verification entries for the exact head. Reviewers assess the
  referenced evidence and any carried-over Deferred or Unproven items.
- List shared paths that multiple units touched, along with any other changed
  paths the contract designates as shared. Approval, contract, rollout and
  rollback each require a summary and an evidence reference. Verification
  entries allow `passed`, `failed` and `pending`. Evidence references are
  operator-supplied text. Keep credentials and other secrets out of the
  ledger. Give the reviewer access to the underlying receipts separately.
- List all expected workflows and required check contexts explicitly. The
  packet uses `requiredGatesForFiles` from the existing aggregate evaluator
  to identify required workflows and their jobs. It gets the live required
  check contexts from GitHub. The operator list
  must cover the union of classic contexts and active ruleset status checks.
  Each list must be non-empty, and the live union must have at least one check.
- For a GitHub check run, use its numeric GitHub App ID. Use `null` for a
  legacy commit status, which has no verifiable check-run App identity. A live
  App-pinned requirement needs the matching App ID on both the ledger entry
  and actual check run. When GitHub allows any source for a context, list each
  actual provider of that context, including the legacy status if present.

## CI evidence and refresh failures

The GitHub reads are GETs to `github.com` through `gh api`. The authenticated
account needs read access to the PR, branch protection, rules, Actions, check
runs, and commit statuses. Classic protection HTTP 404 counts as absence only
after the branch rules read succeeds. Failed, malformed or incomplete reads
stop capture. Active `workflows` (including `required_workflows`),
`code_scanning`, and `merge_queue` rules stop capture in either mode. These
rules require independent evidence of their own requirements.

The packet keeps IDs, links, states and conclusions for exact-SHA workflows,
Actions jobs, check runs and external commit statuses. Skipped jobs remain
visible. Expected workflows need completed-success `pull_request` runs bound
to the same PR, head and base, with a complete current job list and at least
one successful job. An unsupported event on an expected workflow for this PR
or on an Actions run linked to a required check blocks final capture. This
includes `pull_request_target`, `merge_group`, `push`, and manual runs. Runs
with other events can appear as advisory evidence when they match neither
requirement. Each repository-required job name must have exactly one completed,
successful match in the selected run's current attempt. An explicitly required
check needs completed success. Optional skipped jobs are allowed.

For each expected workflow, the highest run number for that workflow identity
is the candidate run. Conflicting workflow IDs, duplicate run numbers and
unproven PR attribution block final capture. Actions check IDs must match a
job's check-run reference for the current attempt of the selected run. Earlier
jobs and checks stay in the packet as history. Rerun all jobs if a partial rerun leaves
required evidence available only from a prior attempt. Ambiguous current check
runs block final capture. For legacy statuses, a newer timestamp supersedes an
older status. A tie at the newest timestamp is ambiguous. These decisions use
GitHub's returned identity and CI results. Reviewers still inspect the actual
execution and receipts where required.

The final refresh reads the protection and CI inventories again and stops if
either changes during collection. Before publishing either packet, the tool
also rechecks PR head and base, the live base branch, local clean `HEAD` and
the ledger contents. Rerun after updating any stale inputs, or after CI has
settled. An invocation takes one snapshot and performs at most one final
stability recheck, with zero wait-for-CI polling.

## Limits and output handling

- Each Git or `gh` command has an 8-second timeout, capped by a 120-second
  capture budget. Each command has an 8 MiB output limit. The ledger limit is
  1 MiB and the local history limit is 500 commits after the merge base.
- Each snapshot invocation allows 200 GitHub requests total, including retries
  and the final recheck. Each paginated endpoint allows ten 100-entry pages.
  Reaching the 1,000-entry ceiling is incomplete, even if GitHub stops
  reporting a next page. Each workflow allows up to five attempts.
- HTTP 500, 502, 503 and 504 get one retry after 250 ms. Other errors,
  including permission errors, rate limits and timeouts, stop immediately.
  Any exceeded bound exits nonzero without a ready packet.
- Large PRs can exhaust these bounds even when every check is green. The
  500-commit limit includes merge commits and empty commits, and job pages
  for all returned workflows and attempts count toward the same 200-request
  budget as the final refresh. If a candidate exceeds a bound, collect and
  verify the exact-candidate evidence from the original sources under the
  existing audit process. Any smaller replacement PR needs its own ledger,
  verification and reviews.
- Choose an existing, trusted output directory outside the repository and its
  worktrees. A private directory owned by the operator is recommended. The
  command validates the paths and acquires an exclusive output lock before
  unlinking the old packet. It atomically publishes a new file with mode `0600`.
  An output symlink is removed as a directory entry. Its target stays untouched.
  The ledger must be a separate input file.
- Consume the packet only when this invocation exits 0 and its stdout line
  `captureId=<id>` matches the top-level `captureId` in the file. This applies
  even when the file says `ready: true`. The command emits the receipt after
  publishing the file and releasing the lock.
- On any failure, treat the output as stale. An early failure, such as a Git
  error or an existing lock, can leave the previous file in place. A cleanup
  error invalidates the capture and preserves any earlier error. If an
  interrupted process leaves a `.<output-name>.packet-lock` file, confirm the
  writer exited before removing the lock and running a fresh capture. Refresh
  the packet if the PR or protection changes.

Run the offline tests with `node --test scripts/agent/packet.test.mjs`.
