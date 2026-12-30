# Dependency preflight

From the repository root, pass one exact public npm version per package. Scoped names and multiple packages use the same argument format. Use the published spelling for legacy mixed-case names.

```sh
node scripts/agent/deps.mjs minimatch@11.0.25 brace-expansion@5.1.6
node scripts/agent/deps.mjs @modelcontextprotocol/sdk@1.32.2
```

Use Node.js 20 or later, Python 3 with PyYAML available under `python3 -I`, npm on `PATH`, and GitHub CLI with access to the public advisory API on `github.com`. The helper parses the pnpm v9 lockfile with PyYAML's `safe_load` in isolated Python mode and resolves npm's `semver` from the real installed npm CLI path. It reports a missing prerequisite explicitly and needs no workspace dependency install.

Each invocation prints one JSON report.

| Field | What it shows |
| --- | --- |
| `targets`, `impactedPackages` | Locked versions, exact snapshot IDs including peer contexts, and incoming references from workspace importers and package snapshots. The graph follows regular, development, optional, and resolved peer edges as recorded in the lockfile. |
| `overrides`, `unusedPins` | Relevant selectors across all majors, with one-based line numbers in `pnpm-lock.yaml`. `observedPins` counts incoming references resolving to the replacement in the selector's parent scope. An unused exact pin has no such reference. An observed replacement alone does not establish which rule selected it. |
| `rangeChecks`, `unmetRange` | The proposed release's declared dependency, optional dependency and peer ranges compared with pinned versions. The helper uses exact-release snapshots when available. For a release absent from the lockfile, it looks for a single snapshot within the same major, preferring snapshots whose incoming declared ranges admit the requested version. A missing or ambiguous context makes the report incomplete. For a new dependency slot it requires an unambiguous exact override that covers the declaration. An absent optional peer may be omitted. |
| `reviewedAdvisories`, `upstreamAdvisories`, `advisoryCoverage` | Applicable GitHub advisories, including checks for relevant unused exact pins listed in `unusedPins`. Reviewed advisories and public upstream repository advisories are queried independently. Withdrawn advisories are ignored. `affectedRanges` lists the affected versions and the first patched version for each matching interval. The advisory-level `firstPatchedVersion` is populated when one interval matches and has a usable fix. Invalid or ambiguous range and patch data make the report incomplete. An explicitly unpublished fix is represented by `null`. |
| `missingEvidence` | Incomplete metadata or advisory reads, unsupported or ambiguous resolutions, and exhausted limits. Findings from successful reads remain visible. GitHub repository URLs on `github.com` and `www.github.com` and GitHub shorthand can identify a repository for upstream advisory checks. GitHub URLs with an ambiguous repository identity, including links to other GitHub subdomains, make the report incomplete. An explicitly non-GitHub upstream is recorded in coverage. A missing or unreadable upstream is incomplete. |
| `proposedScope` | Requested releases, manifest and lockfile review paths, affected packages, and selectors for one approval and one implementation worker. |

Exit code 0 means the preflight collected its evidence. Inspect `unmetRange` and both advisory lists before approving any change. Exit code 1 means the report is incomplete, including invalid arguments, missing prerequisites, missing metadata, and exhausted limits. The helper uses current lockfile evidence and does not run pnpm's resolver for the proposed update.

The command reads the lockfile and issues GET requests to the public npm registry and `gh api` on GitHub. Arguments designate public packages. Further npm package names must appear in public release metadata. Names identified as local or non-registry in the lockfile stay local, including case variants. GitHub receives only public package names and public upstream repository identifiers derived from npm metadata. npm redirects are reported by HTTP status without contacting the destination, and off-endpoint advisory pagination links are rejected. The command makes no install, file edits, approval requests, Git changes, or CI changes. Reverting the helper commit removes the CLI, its tests and this guide.

The helper requests exact versions of `next` and `typescript` directly. For other public packages it selects versions from the full package document (packument). If that document exceeds 12 MiB, the helper stops reading it and uses exact npm lookups for eligible versions needed by the report. That package uses exact lookups for the rest of the invocation. Each lookup shares the same byte cap, timeout, and request budget. An oversized exact response is a terminal failure for that release. Failed fallbacks leave the report incomplete.

## Limits

- The YAML parser has 10 seconds, an 8 MiB input limit, and a 16 MiB output limit. The local npm lookup also has 10 seconds.
- Network reads run sequentially, with at most 8 seconds per attempt, 160 attempts total, and a 120-second network-phase deadline. The npm response cap is 12 MiB and the GitHub response cap is 4 MiB.
- Each advisory list reads at most 5 pages of 50 results. The next cursor is taken from GitHub's pagination header for the same endpoint. A remaining page at the limit makes the report incomplete.
- Each timeout, connection failure or HTTP 408, 500, 502, 503, or 504 gets at most one retry after 500 ms within the same budget. Auth failures, rate limits and other responses fail immediately. There is no polling.

Run the offline fixtures with `node --test scripts/agent/deps*.test.mjs`.
