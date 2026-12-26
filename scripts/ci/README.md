# Reading a failed PR check

Start with the failed job and step on the original commit. A later green commit
can include a fix. A green rerun of the same step on unchanged code is evidence
of an intermittent outcome, but it can also reflect runner load, network
recovery or a changed external service. Keep cancellations and checks that
never ran separate. See [CI routing](../../docs/ci/bjj-486-routing.md) for
how to tell whether an application actually ran.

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
