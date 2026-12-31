# DevOps & Deployment Rules — 브랜치·CI·DB 패치·배포·롤백 규칙

> 대상: 이 저장소의 코드를 어떤 환경에든 내보내는 모든 작업 (사람·에이전트 공통).
> 각 규칙에는 그 규칙을 만든 사고(incident)나 실측 날짜가 붙어 있다. 사고가 없는 규칙은 선호이지 규칙이 아니므로 여기 두지 않는다.
> 저장소 밖(GitHub 브랜치 보호, Vercel 프로젝트 설정, Railway/Lightsail 환경 변수)에서만 확인 가능한 사실은 **[외부]**로 표시했다. 그 값은 코드만 봐서는 알 수 없으니 바꾸기 전에 반드시 실측한다.

**기준 문서 (canonical reference):**

| 주제 | 파일 |
|---|---|
| 릴리스 흐름 개요 | `README.md` → "Deployment and release flow" |
| 백엔드 CI·이미지 빌드·배포 잡 | `.github/workflows/backend-ci.yml` |
| Lightsail 운영 계약 (OIDC, SSM, 롤백) — 프로덕션 주 호스트(2026-10-31 복귀 결정) | `backend/deploy/lightsail/CI_AUTOMATION.md`, `backend/deploy/lightsail/README.md` |
| 수동 Lightsail 운영 | `.github/workflows/lightsail-operations.yml`, `backend/deploy/lightsail/lightsail-cli.sh` |
| DB 패치 | `.github/workflows/database-patches.yml`, `backend/prisma/migrations/`, `backend/prisma/scripts/` |
| 테넌트 격리 롤아웃 | `backend/README.md` → "TENANT_ISOLATION_MODE" |
| 런치 체크리스트 예시 | `docs/plans/2026-09-01-call-inbox-launch-checklist.md` |
| env 매니페스트 | `backend/env.tpl`, `frontend/env.local.tpl`, `~/.agents/bin/env-check` |

---

## 0. 한 줄 요약

**dev 병합이 곧 릴리스일 수 있다고 가정하고, 스키마는 코드보다 먼저, 플래그는 코드보다 나중에 내보낸다.**

---

## 1. 브랜치와 환경

| 브랜치 | 역할 | 프론트(Vercel) | 백엔드 | DB 패치 잡 |
|---|---|---|---|---|
| `dev` | 통합 대상. 모든 feature/fix PR의 목적지 | 빌드 안 함 (2026-08-06부터, [외부] Ignored Build Step) | 배포 없음. 로컬 `localhost:3001`로 테스트 | `apply-dev` (prisma 경로 push 시) |
| `preview` | 릴리스 후보 검증 | preview 빌드 | Google Cloud Run `babyjamjam-api-preview` (`*.run.app`, asia-northeast3, min 0 / max 1), push 시 `deploy-cloudrun` 잡이 자동. runbook: `backend/deploy/cloudrun/README.md` | `apply-dev` (dev DB, BJJ-599) |
| `main` | 프로덕션 | production 빌드 (`admin.babyjamjam.com`, `m.admin.babyjamjam.com`) | **LightNode** 하나(2026-11-27 결정, BJJ-597). 백엔드 경로가 바뀐 push는 검사와 DB 패치 대기 게이트(`wait-database-patches`)가 통과한 뒤, `api.babyjamjam.com` DNS가 LightNode일 때 `deploy-lightnode` 잡이 배포한다. 게이트는 `apply production database patches` 잡의 결과를 확인한다. 검사 범위와 수동 복구 절차는 §3.3을 따른다. **AWS Lightsail은 대기 서버**이고 main push로는 배포되지 않는다(2026-11-28 기준 인스턴스 중지 + 스냅샷 보관, 삭제는 리허설 뒤). 장애 전환 초안은 `backend/deploy/lightsail/COLD_STANDBY_FAILOVER.md`(아직 실행 불가) | `apply-production` |

규칙:

1. **`main`에 직접 커밋 금지.** 승격은 `dev → preview → main` PR로만. (`README.md`)
2. **preview/main 룰셋은 linear history + Vercel deploy 체크 필수** [외부]. squash 승격은 다음 승격에서 대량 add/add 충돌을 만든다 (2026-07 실측, 79건). 승격 PR은 merge commit으로.
3. **dev 호스팅은 없다.** dev Railway는 2026-07-16 삭제, dev Vercel 빌드는 2026-08-06 제거. `*-dev.up.railway.app`, `dev.m.admin.*` 같은 URL을 전제로 한 설정·안내는 전부 오류다.
4. **preview 백엔드는 로컬 개발과 같은 dev Supabase DB를 사용한다** (2026-11-28, BJJ-599). 스테이징의 읽기·쓰기는 공유 dev DB를 대상으로 한다.
5. **업데이트(2026-11-27 사용자 결정, BJJ-597/BJJ-598): 프로덕션은 LightNode 하나, AWS Lightsail은 cold standby.** (2026-10-31의 "Lightsail 주 호스트, LightNode 상시 warm standby" 결정을 대체한다.) 운영 트래픽과 예약 작업(스케줄러·문서 잡·문자 발송)을 처리하는 런타임은 LightNode 하나다. 백엔드 경로가 바뀐 main push는 검사와 DB 패치 대기 게이트가 통과한 뒤 `deploy-lightnode`로 LightNode에만 배포한다. `resolve-backend-deploy-target`(`backend/deploy/fallback-server/ci/resolve-deploy-target.mjs`)은 `api.babyjamjam.com` DNS가 LightNode일 때만 `lightnode`를 돌려주고, DNS가 Lightsail이면(장애 전환 중) **실패**한다 — 그동안의 운영 배포는 사람이 `Lightsail operations` workflow로 한다. 이 확인은 런타임 배포만 막는다: `Database Patches` workflow는 별도로 돈다. 그래서 전환 중에는 이미지 SHA를 고정하려고 main merge를 멈추고, 이와 별개로 운영 DB 패치를 통제한다 — 조건에 맞는 `main` push와 수동 `target=production` 실행이 운영 DB를 패치하므로 수동 운영 패치도 멈추고, 실행 중·큐 대기·승인 대기를 포함해 끝나지 않은 운영 패치 실행이 하나도 없는지 확인한다(패치 실행은 한 번에 하나씩 돌아 큐에 있던 실행이 전환 도중에 시작할 수 있다). `deploy-lightsail`·`deploy-lightnode-standby` 잡과 `ci/standby-decision.sh`·`ci/newer-primary-release.sh`는 삭제됐다. Lightsail 인스턴스는 2026-11-28 중지·스냅샷했고 아직 삭제하지 않았다(삭제는 리허설 뒤). preview는 Cloud Run 그대로다. 장애 전환 절차는 `backend/deploy/lightsail/COLD_STANDBY_FAILOVER.md`에 초안으로 있으며, 그 문서의 차단 항목이 닫히기 전에는 실행할 수 없다. Sentry/컨트롤러 자동 전환은 설치하지 않는다. **어떤 시점에도 스케줄러 lease를 쥔 런타임은 하나여야 한다** (DB lease, ADR-010; 중복 발송 위험, §5 참고). 이 문서 §4.1과 `backend/deploy/**`의 나머지 서술 중 "Lightsail 주 호스트"·"LightNode passive standby"를 전제로 한 부분은 역사 기록이며 BJJ-604에서 정리한다.

---

## 2. PR 게이트 (CI)

PR을 `dev`에 열면 아래 워크플로가 돌고, 필수 체크는 GitHub 브랜치 보호에 있다 [외부].

| 워크플로 | 잡 | 무엇을 막나 |
|---|---|---|
| `backend-ci.yml` | `verify` | type-check, lint, **migrations drift guard** (`prisma migrate diff --from-migrations … --to-schema-datamodel … --exit-code`), 단위 테스트, 배포 자동화 계약 테스트 (`backend/deploy/**/*.test.sh`) |
| `backend-ci.yml` | `auth-e2e` (matrix `tenant_isolation_mode: observe, enforce`) | 인증 e2e. `enforce` leg는 테넌트 격리 위반을 실패로 만든다 |
| `backend-full-flow-ci.yml` | `full-flow` | 워크플로 계약 테스트 (`scripts/ci`), 전체 흐름 e2e (`e2e:full-flow`) |
| `backend-full-flow-ci.yml` | `message-automation-cron` | 워크플로 계약 테스트 (`scripts/ci`), 메시지 자동화 cron e2e (`e2e:message-automation-cron`) |
| `backend-full-flow-ci.yml` | `call-inbox` | call-inbox e2e (`e2e:call-inbox`) |
| `backend-full-flow-ci.yml` | `baby-record-message-groups` (matrix `database: throwaway_baby_send_work, throwaway_baby_bound_expiry`) | `prisma migrate deploy`, baby-record message-groups e2e (`baby-record-message-groups.e2e.spec.ts`) |
| `frontend-ci.yml` / `mobile-ci.yml` | `verify` | type-check, lint, `lint:ui-architecture` **baseline 게이트**, e2e 문자열 drift, build |
| `shared-contracts-ci.yml` | `shared-contracts` | `@babyjamjam/shared` type-check·테스트 |
| `security.yml` | `osv` | lockfile 취약점 (fail-on-vuln) |
| `playwright.yml` | `test` | 수동/PR: 실제 백엔드 대상 인증 라이프사이클 e2e |

규칙:

1. **로컬 최소 검증은 README의 목록 그대로.** `pnpm lint`, `pnpm lint:ui-architecture`, 앱별 `type-check`, `pnpm test`, `pnpm build`. CI가 잡아줄 것을 기다리지 않는다.
2. **`lint:ui-architecture` baseline은 늘어날 수 없다.** 새 위반은 실패. 파일을 정리했으면 `docs/design-system/ui-debt-baseline.json`에서 제거한다.
3. **preview push의 `deploy Lightsail backend` 잡이 빨간 것은 코드 문제가 아닐 수 있다.** 2026-08-30부터 AWS OIDC trust policy 오류(`Not authorized to perform sts:AssumeRoleWithWebIdentity`, PreviewDeployRole)로 실패 중. `gh run list --workflow=backend-ci.yml --branch=preview`로 `pull_request` 런과 `push` 런을 나눠 보고, `pull_request`가 green이면 PR은 정상이다. 수리는 IAM 쪽 별도 작업. **업데이트(BJJ-341, 2026-09-23): preview는 더 이상 Lightsail에 배포하지 않는다(Cloud Run `deploy-cloudrun`으로 전환).** GCP 부트스트랩(`docs/plans/2026-09-23-preview-cloud-run.md` §3)이 끝난 뒤부터 이 OIDC 실패는 preview에 적용되지 않는다 — main의 production OIDC 역할은 Lightsail 복귀 시 `lightsail-operations.yml` `status`로 따로 확인한다.
4. **CI 상태 조회에 `gh run list --commit <sha>`를 쓰지 않는다.** 실행이 있어도 빈 결과를 돌려준다 (2026-08-06 오보 사고). 다음을 쓴다:
   ```
   gh run list --branch <branch> --limit 6 --json headSha,name,status,conclusion \
     --jq '.[] | select(.headSha|startswith("<sha>")) | "\(.status)/\(.conclusion // "-") \(.name)"'
   ```
   잡이 `runner_name: ""`·`steps: 0`이면 러너 미배정(플랫폼 장애)이지 테스트 실패가 아니다.
5. **테넌트 격리 `enforce` leg가 red인 PR은 병합하지 않는다.** BJJ-301(2026-09-01)에서 에이전트 런타임이 enforce에서 깨지는 것을 이 leg가 잡았다.

---

## 3. 데이터베이스 변경

### 3.1 원칙

- **`prisma migrate deploy`는 어떤 원격 DB에도 돌리지 않는다.** 원격 `_prisma_migrations` 히스토리가 로컬 `prisma/migrations`(0_init 재베이스라인)와 diverged라 이미 적용된 변경을 재실행하려 든다 (2026-07-08 확인). CI의 `db:migrate:deploy`는 **일회용 CI DB**에만 쓴다.
- 원격 적용 경로는 두 가지뿐: (a) `database-patches.yml`의 하드코딩 스텝, (b) 수동 `psql`/`prisma db execute --url` + `prisma migrate resolve --applied`.
- 마이그레이션 SQL은 **재실행 안전(idempotent)** 해야 한다. 워크플로가 push마다 전 스텝을 다시 돌린다. `IF NOT EXISTS`, `DO $$ … pg_constraint 조회 … $$` 가드 필수. `RENAME CONSTRAINT`에는 `IF EXISTS`가 없으니 DO 블록으로 감싼다.
- 테이블 RENAME 시 PK·모든 FK·unique index 제약 이름까지 `<newtable>_<col>_fkey` 형태로 같이 RENAME해야 drift guard를 통과한다 (2026-07-16).

### 3.2 새 마이그레이션 PR 체크리스트

1. `backend/prisma/migrations/<ts>_<name>/migration.sql` 추가 + 검증 SQL(`prisma/scripts/verify-*.sql`)이 있으면 함께.
2. **`database-patches.yml`의 세 잡(`apply-dev`, `apply-preview`, `apply-production`) 전부에 스텝 배선.** preview 잡만 `./scripts/run-prisma-db-execute.sh` 래퍼를 쓴다.
   — 사고: PR #503(2026-08-08)이 migrations만 추가하고 배선을 빠뜨린 채 dev에 병합됨. 그대로 승격됐으면 새 Prisma 스키마가 없는 컬럼을 읽어 런타임 파손.
   — 검사: `git log`상 신규 migrations 디렉터리 ↔ `grep migrations/ .github/workflows/database-patches.yml` 대조. 승격 PR을 열기 전 필수.
3. 로컬에서 drift guard 재현: 빈 shadow DB(localhost:5432 `postgres`)에 `prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --exit-code`.
4. 브랜치 스코프 모델을 건드렸으면 `pnpm run tenant:models:generate` 후 생성 파일 커밋 (`tenant-models.drift.spec.ts`가 실패한다).
5. 롤백 SQL을 `backend/prisma/scripts/`에 둔다 (예: `rollback-message-rename.sql`).

#### 3.2.1 BJJ-439 계약 무효화(void) 롤백 규칙 — 롤포워드만

`eformsign_doc.voided_at`/`voided_by`(마이그레이션 `20261014000000_add_eformsign_doc_voided`)를 읽지 않는 이전 릴리스는 컬럼이 남아 있어도 무효화된 계약(서명 완료 포함)을 다시 활성/완료로 취급한다(영수증 링크 재개, 서명 완료 계약 자동 finalize). 따라서:

- **첫 계약이 무효화된 뒤에는 앱을 BJJ-439 이전 릴리스로 롤백하지 않는다.** 문제는 롤포워드(수정 릴리스)로 푼다.
- BJJ-439을 가로지르는 앱 롤백 전에 반드시 `psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f backend/prisma/scripts/preflight-app-rollback-voided.sql`을 실행한다. 무효화된 행이 하나라도 있으면 실패한다(컬럼이 없으면 notice와 함께 통과).
- LightNode Fallback의 수동 롤백(`babyjamjam-fallback-server rollback`, `backend/deploy/fallback-server/operator.sh` `rollback_release`)도 같다. 이 명령은 `previous-image-tag`로 한 단계 되돌리므로, BJJ-439이 들어간 첫 main 배포 직후에는 BJJ-439 이전 릴리스로 돌아간다 — 실행 전에 위 preflight를 먼저 돌린다. 배포 실패 시의 자동 복구(`deploy_release`/`replace_temporary_active_release`)는 직전 실행 중이던 릴리스로만 돌아가므로, BJJ-439을 가로지르는 경우는 첫 배포가 실패할 때뿐이다.
- `rollback-eformsign-doc-voided.sql`은 무효화가 한 번도 없던 DB 전용이며, 무효화된 행이 있으면 DROP을 거부한다.
- preflight는 **실행 시점의 확인일 뿐**이다. 실행 전에 대상 DB에서 계약을 무효화할 수 있는 백엔드를 모두 중지하거나 드레인하고, BJJ-439 이전 런타임이 서빙되는 동안에는 무효화를 사용할 수 없게 유지한다. 그렇지 않으면 preflight와 앱 다운그레이드 사이에 새 무효화가 생길 수 있다.
- `rollback-eformsign-doc-voided.sql`은 카운트 전에 `eformsign_doc`에 ACCESS EXCLUSIVE 락을 잡아 카운트와 DROP 사이에 void가 커밋되지 못하게 한다. 대신 진행 중인 쓰기 뒤에서 대기하므로, 실행 전에 `SET lock_timeout = '5s'` 같은 값을 세션에 설정해 라이브 트래픽 뒤에서 큐잉되는 대신 실패하게 할 수 있다.
- Preview는 dev DB를 사용한다. 무효화와 롤백 조건을 dev와 운영에서 각각 확인한다.
- 두 SQL은 수동 운영자 도구다. `database-patches.yml`에 배선하지 않는다(void 이후 매 패치 런이 실패한다).

#### 3.2.2 계약 authority 전환·앱 롤백 게이트 (2026-11-13 PLAN R4)

이 절은 `eformsign_contract_authority`를 도입하는 후보의 **수동 실행 전 게이트**다. 문서/도구 구현이나 CI 성공은 maintenance, 운영 SQL, 승격·배포, 발송 승인이 아니다. §3.2.1의 voided 롤백 preflight와 기존 릴리스 게이트도 함께 적용한다. 상세 상태/retention 계약은 `docs/adr/ADR-005-durable-eformsign-document-jobs.md`를 확인한다.

**대상 DB를 확인하고 모든 writer를 먼저 차단한다.** Preview Cloud Run은 dev DB를, DNS가 선택한 운영 런타임은 운영 DB를 쓴다. 각 DB를 패치하기 전에 다음 실행 기록을 완성하고 그 DB의 ALL-writer quiesce를 시작한다.

- DB identity(시크릿 제외), 후보 source SHA·이미지 digest/Cloud Run revision, 현재 실행 중인 release와 자동 복구할 previous release의 source·digest를 기록한다. 대상 DB에 접근하는 런타임과 경로를 모두 포함한다. 운영에서는 Lightsail과 LightNode의 active/passive·standby를, dev에서는 Preview의 구/신 revision과 로컬 서버를 확인한다. 각 환경의 별도 API·worker·scheduler, 수동 복구·legacy create·pointer 갱신 경로, lease를 획득하거나 나중에 활성화될 수 있는 런타임도 확인한다.
- 각 writer의 실제 차단/드레인 수단, 리소스/revision, 적용 시각, 진행 중 요청·작업 0의 근거, 재시작·배포·트래픽 변경 뒤에도 차단이 유지되는 근거를 기록한다. accepting 플래그 하나, preview scheduler OFF, health/readiness, DB shared/direct 선택, route `BLOCKED`/`DEGRADED`는 전체 writer 차단 증거가 아니다.
- **현재 소스에서 중앙 ALL-writer fence는 입증되지 않았다.** Fallback `stop`은 후속 deploy의 재기동을 막지 않으며 Cloud Run deploy는 새 revision으로 트래픽을 옮긴다. 기존 제어로 위 증거를 완성할 수 없으면 **패치·승격 직전의 최종 실행 게이트에서 STOP**한다. 운영자가 유지보수 방식과 전체 writer 차단을 결정·승인해야 재개할 수 있다. 여기서는 새 스위치/명령, 운영 승인 또는 자동화 변경을 가정하지 않는다.

**차단 → 승인된 스키마 패치 → 검증 → preview 직전 두 보고서 → main 직전 두 보고서 → compatible main health** 순서를 지킨다.

1. ALL-writer 차단을 유지한 상태에서만 §3.1/§3.3의 승인된 멱등 SQL 경로로 스키마를 먼저 적용한다. 원격 `prisma migrate deploy`/`db push`는 금지한다. `database-patches.yml`의 해당 source/ref와 대상 DB 잡의 실제 성공을 기록한다. Preview는 `target=dev`의 `apply-dev`, 운영은 `target=production`의 `apply-production`을 사용한다. 두 preflight 파일은 자동 패치 workflow에 추가하지 않는다.
2. 소스의 세 patch 잡은 기존 선행 패치 뒤 `20261109120000_add_service_record_day_period_mismatch_kept_at` → `20261110120000_raise_service_record_token_expiry_end_plus_8` → `20261111120000_add_eformsign_contract_authority` → `20261111130000_add_eformsign_document_job_progress_detail` 순서다. 이후 기존 verifier 순서도 유지한다: `verify-service-end-notice-suppression.sql` → `verify-employee-client-hardening.sql` → `verify-replacement-schedule-start-date.sql` → `verify-receipt-link-patches.sql`. 날짜만 보고 다른 순서로 재조립하지 않는다.
3. authority/job generation/progress_detail 컬럼, authority의 scoped NO ACTION FKs·CHECK·unique 제약과 RLS, 필수 SELECT 권한이 실제로 존재하는 schema 증거를 확인한다. `progress_detail` CHECK는 해당 migration에 포함된다. `verify-eformsign-contract-authority.sql`은 fixture를 쓰고 롤백하는 **일회용 owned CI DB 전용** 검증이며 운영 DB에서 실행하지 않는다. 정확한 후보의 fresh PostgreSQL CI에서 전체 migrations → 이 verifier → 실제 SQL-file 테스트 → cleanup 성공을 먼저 확인한다. 배포의 `/health/schema`는 트래픽 전환 후 검사여서 사전 schema 증거를 대신하지 못한다. 스키마/권한 미확인·검증 실패는 STOP이다.
4. 패치 후 차단이 계속 유지됨을 확인하고 **preview 승격 직전** 아래 두 수동 보고서를 승인된 dev direct/session DB URL로 실행한다(저장소 루트 기준). URL 값·고객 식별자·payload는 기록하지 않고 실행 source, 시각, 집계, 종료 코드만 기록한다.

   ```sh
   psql --no-psqlrc --set ON_ERROR_STOP=1 --dbname "$DIRECT_URL" --file backend/prisma/scripts/preflight-eformsign-contract-authority-cutover.sql
   psql --no-psqlrc --set ON_ERROR_STOP=1 --dbname "$DIRECT_URL" --file backend/prisma/scripts/preflight-app-rollback-contract-authority.sql
   ```

   두 도구는 `REPEATABLE READ READ ONLY`, `row_security=off`, 안전한 search_path, lock 5초/statement 30초 제한으로 집계만 출력한다. writer를 잠그거나 데이터를 고치지 않는다. 누락 테이블/컬럼·권한/RLS·timeout·알 수 없는 상태는 0건이 아니라 실패다. 거부는 집계 NOTICE 뒤 EXCEPTION/비영 종료 코드이며 성공 verdict가 없어야 한다. 성공은 종료 0과 다음 verdict **정확히 하나**다.

   | 도구/상태 | verdict와 의미 |
   |---|---|
   | cutover, legacy와 bound/authority 작업 모두 없음 | `LEGACY_CUTOVER_CLEAR` — 그 snapshot의 legacy blocker 없음 |
   | cutover, legacy 없음·bound 작업 또는 authority만 있음 | `COMPATIBLE_FORWARD_ONLY_OLD_ROLLBACK_UNSUPPORTED` — 이미 호환성이 입증된 후보로의 forward eligibility만 의미. 첫 main 전환/구 앱 롤백 허가가 아님 |
   | rollback, authority/미해결 효과/bound nonterminal 모두 없음 | `OLD_APP_ROLLBACK_PREFLIGHT_CLEAR` — 계속 차단된 동안의 구 앱 롤백 사전 조건만 충족 |

   cutover는 unbound staff-contract create의 queued(재시도 포함)/processing/reconciling/requires_attention, payload 또는 active key가 남은 failed, payload가 만료·purge됐어도 같은 scope의 미해결 create/create_draft 효과가 남은 failed를 거부한다. service-record request key와 revision payload는 별도 집계하며 계약 job으로 바꾸지 않는다. 모든 started/uncertain create/create_draft 효과를 durable authority reference의 bound/unbound로 구분하고 unbound 효과는 job 유무와 무관하게 거부한다. 업무 generation 문자열이 authority UUID와 같다고 추측하지 않는다. legacy blocker는 기존 호환 앱/운영자 경로로 해결하고 전체 차단·새 보고서를 다시 확인한다. 자동 완료·재발송·backfill은 하지 않는다.
5. preview에서는 health/UI/read-only 검증만 수행한다. 운영 전환에서는 **main이 검증된 authority-compatible source/artifact로 건강하게 실행될 때까지 모든 운영 계약 writer를 차단**한다. API/legacy/pointer/manual 경로도 포함한다. preview lease owner는 0이다.
6. **첫 main 배포 직전에도 운영 DB의 ALL-writer quiesce 아래 두 보고서를 모두 새로 실행**한다. Preview 보고서는 dev DB의 결과다. 사이에 구 main writer가 재개됐다면 다시 전체를 차단하고 새 보고서를 얻는다. 첫 main 배포 실패 시 Lightsail `deploy_environment`, Fallback `deploy_release`/`replace_temporary_active_release`는 현재의 구 릴리스를 자동 복구한다. 이를 끄는 기존 스위치는 없다. 따라서 첫 main 전환은 **모든 phase의 authority 0(닫힌 closed 포함), generation-bound nonterminal job 0, 모든 미해결 create/create_draft 효과 0, legacy report clear**가 필수다. 어느 집계든 blocker가 있거나 보고서가 실패하면 최종 실행 게이트에서 STOP하고 운영자 결정을 기다린다. `roll-forward-only`라는 선언이나 새 후보의 호환성만으로 이 첫 전환 조건을 우회하지 않는다.
7. 보고서부터 compatible main 배포·health/source·digest 확인까지 ALL-writer 차단을 연속 유지한다. 자동으로 구 앱이 복구되면 차단을 유지하고 재시도 전에 두 보고서를 다시 실행한다. 예외적으로 **기록된 previous release 자체가 이미 authority-compatible source+digest로 검증된 경우에만** compatible previous-artifact 경로를 고려할 수 있다. closed 및 미해결 reference가 있는 terminal history의 retention, unresolved guard와 provider 경로 검증 근거를 기록한다. 근거가 없으면 검증된 롤백 타깃은 없고 roll-forward-only이며, 자동 구 버전 복구가 가능한 첫 배포는 여전히 STOP이다.
8. writer 재개 전에 기존 `status`, `standby-status`, `lightsail-operations.yml` `status` 경로로 서빙하거나 lease를 잡을 수 있는 **모든** 런타임의 source·digest/revision·역할을 기록한다. DNS가 선택한 active와 lagging standby까지 확인하고 허용된 호환 writer만 재개한다. 활성 production scheduler owner는 정확히 1, preview는 0으로 유지한다. 내부 health, public edge, `/health/schema`, 계약 regression/smoke, 오류율·latency·재시작/연결 상태와 관찰 기간, 안전한 rollback rehearsal 등 기존 게이트는 별도로 충족한다. SQL 성공은 런타임 검증/운영 승인을 대신하지 않는다.

**롤백에는 failover도 포함한다.** 수동·자동 앱 롤백, 구 preview revision으로의 트래픽 복귀, recorded/passive/lagging standby 활성화, temporary-active failover 및 failback은 타깃 source+digest의 authority 호환성이 입증되지 않으면 모두 구 앱 롤백으로 취급한다. 실행 전에 전체 차단·새 rollback preflight와 §3.2.1의 voided 검사를 적용하고, 구 코드가 쓰기를 할 수 있는 동안 차단을 유지한다. authority는 **closed라도 한 행이면** 구 retention의 terminal DELETE가 FK `23503`을 일으킬 수 있다. authority/history 삭제, FK 완화, destructive down migration으로 통과시키지 않는다. 두 보고서가 통과해도 다른 롤백 게이트와 최종 운영 승인은 남는다. 실제 운영 상태·차단 성공·호환 아티팩트·rollback rehearsal은 이 문서 작성으로 검증되지 않았다.

### 3.3 적용 순서 — 스키마가 코드보다 먼저

- **마이그레이션이 있는 변경은 dev 병합 전에 스테이징의 dev DB와 운영 DB를 먼저 패치한다.** 운영 DB 패치는 기존 승인 절차를 따른다.
  ```
  gh workflow run database-patches.yml --ref dev -f target=production
  gh workflow run database-patches.yml --ref dev -f target=dev
  ```
  `--ref dev`가 핵심이다. 승격 전 preview/main의 워크플로 사본에는 새 스텝이 없다. `apply-production`은 `if: always()`라 skip된 preview 잡에 막히지 않는다.
- `backend/prisma/**`, `backend/scripts/replay-service-record-patch.sh`, `.github/workflows/database-patches.yml`이 바뀌면 push 트리거가 **백엔드가 실제로 쓰는 DB**를 패치한다 (BJJ-484).
  - `dev`·`preview` push와 `target=dev` dispatch는 **dev DB**를 패치한다 (`apply-dev`).
  - `main` push와 `target=production` dispatch는 **운영 DB**를 패치한다 (`apply-production`).
  - 별도 DB(`PREVIEW_DATABASE_URL`)는 수동 `target=preview` dispatch로 패치한다 (`apply-preview`). dispatch 기본값이 `preview`이므로 스테이징 DB를 수동 패치할 때는 `target=dev`를 직접 선택한다.
  - 백엔드 배포 게이트(`wait for database patches`)는 같은 커밋의 `Database Patches` push 런과 대상 잡의 성공을 확인한다. `preview`는 `apply dev database patches`, `main`은 `apply production database patches`를 확인한다. push 런이나 대상 잡이 성공하지 못했으면, 같은 브랜치에서 그 push 런보다 나중에 생성된 런의 대상 잡이 성공했을 때 복구 런 ID를 남기고 통과한다. 해당 런이 진행 중이면 완료를 기다린다.
  - 패치 트리거 경로가 바뀌지 않아 같은 커밋의 push 런이 없으면, 게이트는 조회 시작 전에 생성된 같은 브랜치의 `Database Patches` 런을 생성 시각 기준 최신순으로 확인한다. 같은 커밋의 수동 dispatch도 이력에 포함한다. 아직 끝나지 않은 런은 최대 120분 동안 완료를 기다리고, 시간 초과 시 배포를 차단한다. 대상 잡이 없거나 `skipped`인 런은 런 자체의 결론이 `success`일 때만 건너뛴다. 대상 잡이 `success`면 통과한다. 대상 잡이 실패·취소되었거나, 성공하지 못한 런에서 대상 잡이 없거나 `skipped`이면 해당 런의 URL과 함께 배포를 차단한다. 해당하는 런이 없거나 API를 재시도한 뒤에도 조회할 수 없으면 경고를 남기고 진행한다.
  - 차단되면 오류에 표시된 `Database Patches` 런을 재실행하거나 대상 DB를 수동 패치한다. 수동 복구 명령은 `main`에서 `gh workflow run database-patches.yml --ref main -f target=production`, `preview`에서 `gh workflow run database-patches.yml --ref preview -f target=dev`다. 대상 잡의 성공을 확인한 뒤 차단된 Backend CI 워크플로의 실패한 잡을 재실행하거나 다시 push한다.
  - Cloud Run 배포 잡은 마지막에 `/health/schema`로 Prisma 컬럼이 DB에 모두 있는지 확인한다. 이 확인은 트래픽이 새 리비전으로 넘어간 **뒤에** 실행되므로 드리프트를 배포 후에 감지할 뿐 막지는 못한다.
  - `dev`·`preview` push와 `target=dev` dispatch는 `database-patches-dev`를, `main` push와 `target=production` dispatch는 `database-patches-production`을 쓴다. `target=preview`는 `database-patches-preview-db`를 쓴다. GitHub은 그룹당 실행 1개 + 대기 1개만 유지하므로 더 새로운 런이 대기에 들어오면 이전 대기 런이 취소된다. 대상 패치가 취소되면 위의 재실행 또는 수동 dispatch 절차로 복구한다.
  - `dev`와 `preview`가 `database-patches-dev`를 공유하므로 `preview` push가 대기 중인 `dev` push 런을 밀어낼 수 있다. `dev` push에는 배포 게이트가 없어서 dev DB가 `dev` HEAD보다 뒤처질 수 있다. 복구하려면 `gh workflow run database-patches.yml --ref dev -f target=dev`를 실행한다.
- 사고: PR #830(2026-10-18) 당시 Preview가 운영 DB를 쓰던 시기에, 승격 후 운영 DB에 마이그레이션 6개가 없어 Preview 고객 화면에서 500이 발생했다 (BJJ-484). 수동 `-f target=production` dispatch(run 39125064314)로 복구. 원인은 preview push가 `apply-preview`(다른 DB)만 실행하고 `apply-production`을 skip했는데도 런이 `success`로 끝나 게이트를 통과한 것이다.
- 사고: `eformsign_doc` 컬럼(PR #407, 2026-07-28). 앱은 배포됐는데 프로덕션 DB에 컬럼이 없던 하루 동안 호환 SELECT가 `templateId`를 null로 채워 **10분 중복 발송 가드가 조용히 무력화**됐다. 2026-07-29 11:52 수동 dispatch로 복구.
- 같은 유형: PR #616(2026-09-03). `backend-ci`가 `database-patches.yml`의 production 승인 대기와 무관하게 ~20분 만에 배포를 끝냈고, 새 코드가 아직 없던 `employee_schedule.terminated_at`/`scheduler_lease`를 조회해 데스크톱 목록이 500으로 빈 상태가 됐다.
- 승격 후 확인: `git show origin/main:.github/workflows/database-patches.yml | grep -c '<패치 이름>'`.
- **이 사고 이후 `backend-ci`는 `preview`/`main` push에서 같은 커밋의 `Database Patches` push 런을 확인한다** (잡 `wait for database patches`, `backend/deploy/ci/wait-database-patches.sh`). `resolve-backend-deploy-target`(따라서 그 뒤의 배포 잡도 — preview는 BJJ-341부터 `deploy-cloudrun`, main은 DNS가 가리키는 대상 — `deploy-lightsail`(+ `deploy-lightnode-standby`) 또는 장애 중 `deploy-lightnode`)이 이 잡 뒤에 걸린다. 2026-09-03 오너 결정으로 GitHub `Production` environment의 필수 리뷰어를 제거해 **production 패치도 preview와 같이 main push에서 자동 적용**된다. 따라서 정상 경로는 push → 패치 자동 적용 → (수 분 뒤) 배포 자동 이어짐이고, 패치가 실패하면 배포는 실행되지 않는다. 이 대기 잡은 `backend-deploy-wait-<ref>` concurrency 그룹(`cancel-in-progress: true`)으로 묶여 있어, 같은 브랜치에 더 새로운 커밋이 push되면 이전 커밋의 대기 잡이 취소되고(따라서 그 커밋의 배포도 실행되지 않고) 최신 커밋만 배포로 이어진다 — 오래된 커밋이 나중에 도착해 최신 커밋의 배포를 덮어쓰는 경합을 막는다. 패치 런 출현 대기는 최대 10분, 완료 대기는 최대 120분이며 초과 시 스크립트가 `::error::`로 실패한다(대기 잡 전체의 상한은 `timeout-minutes: 150`이다). 실패 시 위의 재실행 또는 수동 dispatch 절차를 따른다. 이 자동화는 §3.1의 멱등 SQL 원칙을 전제로 한다.

### 3.4 프로덕션 수동 적용 함정 (2026-07-16 실측)

1. `DATABASE_URL="<prod>" pnpm exec prisma db execute --file …`는 **`backend/.env`의 DATABASE_URL(dev)에 덮여 dev에 적용된다.** 성공 메시지가 떠도 prod 미적용. 반드시 `--url "<prod>"` 또는 psql로 명시.
2. prod pooler(6543, transaction mode)로 DDL을 실행하면 hang/timeout. DDL은 **DIRECT_URL(5432, session mode)**로:
   ```
   { printf "SET lock_timeout='20s';\n"; cat migration.sql; } | psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -q
   ```
3. prod 조회 검증은 PrismaClient에 URL 명시 + 4~6회 retry (pooler 간헐 끊김).
4. prod DB URL은 `backend/.env.orig-prod-shared`에 있다. 로컬 `backend/.env`는 2026-07-28부터 dev Supabase(`ebiughoiebblasxwgxbe`)를 가리킨다. 프로젝트 id를 눈으로 확인하고 실행한다.
5. dev/production db-patches 잡은 GitHub 시크릿 부재로 "Check database secrets"에서 실패할 수 있다 [외부]. 그 경우 수동 적용만 가능하며, 적용 후 `prisma migrate resolve --applied <name>`으로 기록한다.

---

## 4. 백엔드 배포 (이미지 빌드 · Lightsail)

> **2026-10-31 결정: Lightsail을 다시 프로덕션 주 호스트로 쓴다** (production 전용 — preview는 Cloud Run). **전환(§4.1 "복귀") 완료 전까지는 LightNode가 계속 실서빙 호스트다** — §4.1 "현재 상태" 참고. 이미지 빌드(`build-lightsail-image` 잡, `backend/Dockerfile.lightsail`)는 Lightsail, LightNode, Cloud Run이 같이 쓴다. Lightsail 호스트의 preview Compose 스택은 쓰지 않는다.

`preview`/`main` push → `backend-ci.yml`이 `backend/Dockerfile.lightsail`로 **불변 커밋 이미지**(`ghcr.io/jaino-song/babyjamjam-admin-backend:<sha>`)를 빌드 → OIDC로 브랜치 스코프 역할을 얻어 **고정 SSM 문서**로 호스트에 그 이미지를 활성화. 호스트는 이미지를 빌드하지 않는다.
**preview는 BJJ-341(2026-09-23)부터 이 경로를 벗어난다:** 같은 GHCR 이미지를 `deploy-cloudrun` 잡이 Artifact Registry로 복사해 Cloud Run `babyjamjam-api-preview`에 배포하며, preview env는 호스트 `backend.env`가 아니라 **Secret Manager + 매니페스트**(`backend/deploy/cloudrun/service.preview.yaml`)에 산다. runbook: `docs/plans/2026-09-23-preview-cloud-run.md`. 아래 표의 Lightsail 규칙은 main에 적용된다.

| 항목 | 규칙 |
|---|---|
| 승인 | 수동 승인 없음(2026-09-03). `main`/`preview` 모두 CI 통과 후 자동이며, 같은 커밋의 `Database Patches` 런이 성공한 뒤에만 배포 잡이 실행된다(§3.3). 과거 문서의 `approve-lightsail-production` 잡은 존재하지 않는다 |
| 자격 | OIDC trust policy가 preview↔`refs/heads/preview`, production↔`refs/heads/main`으로 고정. feature 브랜치는 환경을 참조해도 권한이 없다 |
| 검증 | 배포 잡은 SSM 결과의 `environment`/`current_tag`/`current_digest`가 요청과 정확히 일치해야 성공 처리 |
| 수동 운영 | `lightsail-operations.yml` (`status` / `deploy` / `operator-upgrade`, environment 선택) 또는 `backend/deploy/lightsail/lightsail-cli.sh` (gh CLI 인증 사용, 로컬 AWS 자격 불필요) |
| 롤백 | 호스트의 설치된 CI operator가 `previous-image-tag`로 되돌린다. 저장소의 `rollback.sh`는 **retired** — 직접 실행하면 거부한다. 롤백도 `lightsail-operations.yml`을 통해서만 |
| 헬스 | `GET /health`(liveness, 항상 200), `GET /health/ready`(DB `SELECT 1` + revocation 플래그, 실패 시 503). 배포 후 두 엔드포인트를 확인한다 |
| preview 스케줄러 | Cloud Run preview 매니페스트(`backend/deploy/cloudrun/service.preview.yaml`)는 `SCHEDULERS_ENABLED=false`를 고정한다. Lightsail deploy/rollback 스크립트도 preview의 `backend.env`에 같은 값을 요구한다. lease·reconcile 설정은 runbook §1 참고 |
| 시크릿 | 호스트 `/opt/babyjamjam/environments/<env>/backend.env`는 root 0600. 커밋 금지, 터미널에 전문 출력 금지 |

### 4.1 Fallback Server (LightNode VPS)

| 항목 | 규칙 |
|---|---|
| 역할 | 상시 API-only warm standby(장애 후 Release하지 않음). 프론트 배포 아님. 호스트명 `api.babyjamjam.com`은 그대로 두고 DNS 소유권만 바뀐다. DNS가 Lightsail이면 main push마다 `deploy-lightnode-standby`가 restricted `deploy-standby`로 passive 릴리스를 갱신한다 — Lightsail에 성공한 최신 백엔드 릴리스로 수렴한다. 상태는 restricted `standby-status`로 읽는다 (`present`=정상 passive, `recorded-unhealthy`=릴리스 기록은 있으나 컨테이너 중지·재시작 중, `none`=기록 없음). 판정(`ci/standby-decision.sh`): `none` → 배포 · 기록 태그가 이 커밋의 조상 → 배포 · 같은 태그+`present` → superseded · 같은 태그+`recorded-unhealthy` → 같은 릴리스 재배포(복구) · 기록 태그가 더 새 커밋 → 상태와 무관하게 superseded(그 standby가 비정상이면 기록된 커밋의 잡을 재실행해 복구) · 갈라진 히스토리·모르는 태그·잘못된 상태 → 실패. 그 전에 GitHub API(`ci/newer-primary-release.sh`)로 이 커밋의 후손 커밋 중 "deploy Lightsail backend"가 성공한 런이 있으면 배포를 superseded로 바꾼다(실패 판정은 덮지 않음; API 오류·목록에 아직 없는 잡은 빨간 실패 → 재실행). 수용한 위험: 조회 시점 이후 더 새 릴리스가 Lightsail에 성공하고 그 standby 잡이 실패하면 standby가 한 릴리스 뒤처질 수 있다 — 그 실패한 잡을 재실행하면 따라잡는다. 프로덕션에는 영향 없음. 전환 드레인 중(DNS는 Lightsail, LightNode는 아직 temporary-active)의 main push는 host가 passive가 아니어서 `deploy-lightnode-standby`가 빨갛게 실패한다 — 예상된 동작이며 드레인 뒤 재실행한다 |
| 바인딩 | Fallback API `127.0.0.1:3101`, 컨트롤러 `127.0.0.1:3102` (`POST /sentry/uptime-alert`, `GET /health`만) |
| DB | 프로덕션 DB만. 활성화 전 **Production DB identity hash 게이트**(`approved-production-db-ref.sha256`) 통과 필수 |
| 비활성 기능 | 스케줄러, 자동완료, eformsign 문서 잡 intake/worker, unlocked reconcile, Aligo — standby(passive)에서는 Compose에서 하드 비활성화. 켜지 않는다. 예외: 장애 runbook("전환" ③)의 `temporary-active`만 lease 게이트 아래 켠다 |
| 전환 (수동 runbook) | AWS 장애 시: ① Vercel DNS `api`/`A`를 LightNode로 PATCH 후 재조회 ② Caddy가 인증서를 받을 때까지 대기(10분 기한) ③ 기록된 passive 릴리스와 일치하는 **새 기한부 temporary-active 승인 아티팩트**를 준비(operator `validate_temporary_active_approval`가 검사)하고 `temporary-active`(또는 persistent active) 기동 후 `/health/lease`에서 LightNode가 lease를 쥐었는지 확인. 컨트롤러 자동 전환 경로(Sentry Uptime → 컨트롤러)는 코드에만 있고 설치하지 않는다 |
| 복귀 (failback) | **자동 failback 없음.** ① 미리 `api` TTL을 60초로 ② Lightsail 배포·`curl --resolve api.babyjamjam.com:443:<고정 IP>`로 헬스+유효 인증서 확인(Caddy 인증서가 만료돼 DNS 전까지 갱신 불가면, 10분 기한을 선언하고 ③ 뒤 기한 안에 인증서가 안 나오면 아래 순서로 되돌린다) ③ DNS를 Lightsail로 PATCH·두 리졸버로 확인 ④ 이전 TTL+15분 동안 LightNode가 남은 클라이언트를 계속 서빙(lease·Aligo 유지), 접근 로그에 5분간 새 요청이 없으면 ⑤ LightNode `stop` → `deploy-standby`(같은 릴리스) → Lightsail이 lease를 쥐었는지 확인. Valkey는 옮기지 않는다(전부 폐기·재생성 가능, 상태는 Postgres). 드레인 중에는 실시간 힌트가 호스트를 넘지 않아 다른 호스트의 변경은 다음 재조회 때 보인다. 되돌리기(rollback): (1) Lightsail 스케줄러를 끈다 — `SCHEDULERS_ENABLED=false`로 재배포하거나 API를 멈춤 (2) `scheduler_lease`가 비었는지 확인 (3) 기록된 passive 릴리스와 일치하는 새 기한부 temporary-active 승인 아티팩트로 LightNode를 temporary-active 재기동하고 lease를 쥐었는지 확인 (4) DNS를 LightNode로 되돌리고 같은 방식으로 드레인 |
| 사전 점검 | `lightnode-preflight.sh`, `NETWORK_PREFLIGHT.md`. 컨트롤러 arm/disarm은 `CONTROLLER_OPERATIONS.md` |
| 현재 상태 | **2026-11-28(BJJ-598): LightNode가 유일한 운영 호스트로 확정됐다. Lightsail 인스턴스는 중지 상태로 남아 있고(삭제 전) 스냅샷 `babyjamjam-admin-server-cold-standby-20261128`이 있다. main push의 Lightsail 배포와 LightNode passive standby 배포는 없어졌다. 이 표의 "역할" 행 등 warm standby 서술은 역사 기록이다.** 2026-09-03부터 프로덕션 DNS가 Fallback을 가리켜 프로덕션 트래픽을 서빙 중(`runtime_mode=temporary-active`). **2026-11-04 상태 기록(BJJ-493): Lightsail 복귀는 운영자 결정으로 보류 중이다. 공개 lease 응답과 운영 DB의 만료되지 않은 `background-owner` 갱신에서 LightNode 소유를 확인했다. Lightsail의 직접 eligibility 응답은 아직 미확인이다.** 컨트롤러는 설치·arm하지 않는다. 바뀌면 README와 이 표를 같이 갱신 |

Railway 관련 (역사·잔존 — 프로덕션 런타임 아님):

- Railway 배포 브랜치는 `DeploymentTrigger` GraphQL로만 바꿀 수 있다 (CLI·MCP에 필드 없음). 2026-07-29까지 **네 환경 모두 `dev`에서 배포**되던 것을 main/preview/dev로 교정했다. 변경은 다음 push부터 적용된다.
- Railpack 빌더는 빌드/런타임 이미지가 분리된다. 런타임 apt 패키지(Chromium 라이브러리 등)는 `RAILPACK_DEPLOY_APT_PACKAGES` 변수로, 변수 변경만으로는 리빌드되지 않으니 빈 커밋으로 트리거.
- `backend/railway.json`은 아직 커밋돼 있고 README 본문도 "Railway for the API"라고 적혀 있다. 둘 다 stale이다 — 정리 시 이 문서 §1-5와 같은 커밋에서 갱신한다. Lightsail `backend.env` 값의 출처가 Railway 환경 변수였다는 점만 역사로 남긴다.

### 4.2 Valkey 복구 — 펜스 절차만 허용 (2026-10-30)

백엔드는 실시간 변경 힌트를 Valkey Stream으로 공유하고, 클라이언트는 커서로 이어받는다. 연속성은 **실행 중인 Valkey 프로세스의 신원**(`run_id`, `master_replid`)으로 증명하는데, 이 값은 Valkey가 재시작·승격될 때마다 바뀐다. 프로세스를 그대로 둔 채 데이터만 되돌리면(아래 금지 목록) 신원이 같아서 클라이언트가 "놓친 게 없다"고 믿고 갱신을 조용히 놓친다. 그래서 Valkey 데이터 복구는 아래 절차로만 한다.

| 항목 | 규칙 |
|---|---|
| 유일한 경로 | `babyjamjam-fallback-server valkey-restore <백업 절대경로> --confirm-fence` (백업은 RDB 파일 또는 `appendonly.aof.manifest`가 있는 `appendonlydir`). 확인은 플래그뿐이다 — operator는 root로 비대화식 실행되므로 프롬프트가 없고, 플래그가 없으면 컨테이너를 건드리기 전에 거부한다 |
| 단계 | ① 사전점검: 넘겨받은 백업 경로는 **한 번만** 읽어 root 전용(0700/0600) 스냅샷(`/opt/babyjamjam-fallback-server/valkey-restore-snapshot/`)으로 복사하고 해시를 기록한다. 이후 무결성 검사·임시 로드·실제 스테이징은 모두 이 스냅샷만 쓴다(그 뒤에 원본 파일을 바꿔도 영향이 없다). 스냅샷을 네트워크 없는 임시 컨테이너에 로드해 지문(DBSIZE, `realtime:entity-changes`의 `last-generated-id`, 영구 키 이름·타입 표본 해시) 기록 + 현재 `run_id` 기록 → ② 펜스: 마커 `state/valkey-restore-fence` 기록 후 API 컨테이너 정지·확인(백엔드의 Prisma extension이 힌트의 유일한 작성자이므로 백엔드 정지가 곧 작성자 펜스) → ③ Valkey를 **먼저** 정지하고 교체 전 데이터를 시각 표기 사본으로 보존한 뒤 복구(적재 직전 스냅샷을 다시 해시하고, 볼륨에 스테이징된 바이트도 읽기 전용 컨테이너에서 해시해 기록된 다이제스트와 같아야 한다 — 다르면 펜스를 유지한 채 중단), 새 프로세스로 기동 → ④ 검증: PING, master, 복구된 데이터 = 백업 지문, `run_id` 변경(둘째 조건) → ⑤ **별도 명령** `valkey-restore --reopen --confirm-reopen`으로 API 재기동·헬스 확인 |
| 중단·재실행 | 어느 단계에서 실패하거나 신호를 받아도 API는 정지 상태, 마커는 유지되고 재개/롤백 방법이 출력된다. 같은 백업으로 다시 실행하면 기록된 스냅샷(먼저 재해시)으로 이어서 끝난다(멱등). 경로나 내용이 다르면 거부한다. `--reopen` 중 API 기동 뒤 신호·실패로 끝나도 종료 경로가 API를 정지하고 **확인한 뒤에만** "정지 상태"라고 출력한다(확인 못 하면 마커를 유지하고 API가 떠 있을 수 있다는 경고와 `docker stop` 명령을 출력, 종료 정리 중 두 번째 신호는 무시). 마커와 스냅샷만 지우려면 `--abort --confirm-fence` — API 정지를 확인한 뒤에만 마커를 지우고, 확인 못 하면 거부하며 마커를 유지한다 |
| 롤백 | `babyjamjam-fallback-server valkey-restore --rollback <valkey-replaced>/<타임스탬프>/appendonlydir --confirm-fence` (RDB만 있는 사본이면 `.../dump.rdb`). **펜스 안에서만** 실행된다 — 마커가 없으면 거부하고(그때는 일반 복구가 경로다) 사본 경로는 `valkey-replaced/<타임스탬프>/` 바로 아래의 `appendonlydir`/`dump.rdb`만 받는다(심볼릭 링크·밖의 경로는 거부). 사본도 새 백업과 같은 스냅샷·검증·지문·스테이징 확인을 거치고, 마커는 내내 유지되어 모든 시작 경로가 계속 거부되며, 새 대상이 마커에 기록되고, 검증된 펜스 상태로 끝나서 `--reopen --confirm-reopen`이 유일한 복귀 경로다. 롤백이 교체하는 데이터도 사본으로 남고, 중단되면 같은 명령을 다시 실행한다. 먼저 `--abort`하면 시작 경로 보호가 사라지므로 하지 않는다 |
| 펜스가 프로세스보다 오래 간다 | 마커가 있는 동안 `deploy`, `temporary-active`, `replace-temporary-active`, `extend-temporary-active`, `adopt-persistent-active`, `rollback`, CI deployer(`main` push의 `deploy-lightnode`)는 모두 거부한다. `stop`, `guard-expiry`, 만료 유닛, `status`는 시작 경로가 아니므로 계속 동작한다. 마커는 재기동 성공 또는 `--abort`로만 지워진다 |
| 재기동 조건 | 실행 직전에 flock 아래에서 다시 확인한다: temporary-active는 만료가 *지금 + 준비 대기(150초)* 이후이고 만료 타이머가 살아 있을 것, persistent-active는 보호된 shutdown 정책과 마스크 유닛이 유효할 것, passive는 컨테이너 게이트가 passive일 것. 그 밖의 상태(승인 만료 등)는 복구 자체는 성공이므로 펜스만 풀고 API는 **시작하지 않으며**, 정상 `temporary-active` 승인 절차 또는 `adopt-persistent-active`를 안내한다. 승인을 우회하지 않는다 |
| 재기동 방식 | `compose up`이 아니라 기록된 컨테이너를 `docker start`한다(`up`은 컨테이너를 새 ID·재시작 정책으로 재생성해 `extend-temporary-active`의 컨테이너 ID 보존 불변식을 깨뜨릴 수 있다). 이후 정상 `status` 검증을 통과해야 한다. 스케줄러 lease(`scheduler_lease`)는 정지된 API가 SIGTERM에 반납하거나 TTL 90초에 만료되고, 재기동된 API(같은 holder id, 새 instance id)가 다시 잡는다 — `lease_held=true`가 보이기까지 최대 약 90초 |

**금지 — 실시간 Valkey 데이터를 아래 방법으로 되돌리지 않는다:** 실행 중인 서버에 대한 `RESTORE … REPLACE`나 키 복사, 실행 중인 컨테이너 아래의 볼륨 파일 교체, 기존 `appendonlydir`가 있는 상태에서 RDB만 복사(Valkey 8은 `appendonly yes`이면 `appendonlydir`만 읽고 `dump.rdb`를 무시하므로 **옛 데이터가 조용히 서빙된다**. `appendonlydir`를 지우면 빈 상태로 시작한다), 백엔드가 떠 있는 동안의 쓰기. `DEBUG RELOAD`는 Valkey 8에서 기본 비활성(`enable-debug-command no`)이라 지금은 실행되지 않지만, 켜더라도 같은 이유로 금지다. 실제 위험은 실행 중인 서버에 대한 `RESTORE`/키 복사와 펜스 없이 쓰기가 계속되는 구간이다.

**부수 효과를 알고 복구한다.** 이 Valkey에는 실시간 힌트 외에 rate limit, 락(`agent-action-sweep`, eformsign backfill/operation), eFormsign 스냅샷·상태 데이터도 있다. 복구는 이 전부를 백업 시점으로 되돌리며 **남아 있던 락도 함께** 되돌아온다. 실시간 데이터만 문제라면 복구가 필요 없다 — 비어 있는 새 Valkey는 실시간에 항상 안전하다(클라이언트가 한 번 새로 가져올 뿐).

**앱의 Valkey 사용자는 `INFO`(`@dangerous`) 권한을 유지해야 한다.** 막으면 연속성 증명이 fail-closed로 떨어져 모든 재연결이 전체 새로고침을 한다.

Lightsail(2026-10-31 복귀)에도 같은 펜스 절차를 적용한다 (the same fenced steps apply on Lightsail). Valkey는 호스트마다 따로라 Lightsail↔LightNode 전환 때 자동으로 옮겨지지 않는다 — 전환 전 키 분류(폐기·재생성·이전 필요)를 먼저 한다. 절차 상세와 테스트: `backend/deploy/fallback-server/README.md` → "Fenced Valkey restore", `operator.valkey-restore.behavior.test.sh`.

---

## 5. 스케줄러·기능 플래그 (플래그는 코드보다 나중에)

플래그가 필요한 기능은 **코드 배포 → DB 패치 → 플래그 ON** 순서로 내보낸다. 플래그가 먼저 켜지면 없는 컬럼을 읽는다.

| 플래그 | 위치 | 규칙 |
|---|---|---|
| `SCHEDULERS_ENABLED` | Lightsail 호스트 env (main 주 호스트) · LightNode 호스트 env (활성일 때만 true, standby는 Compose가 false 고정) · Cloud Run preview 매니페스트 하드코딩 (BJJ-341부터) | production 런타임 **하나**만 true. preview는 항상 false (백엔드 기본값 true — 매니페스트 누락 금지) |
| `CONTRACT_AUTO_FINALIZE_ENABLED`, `CONTRACT_AUTO_FINALIZE_SINCE` | 백엔드 env | 계약서 자동 검토완료 스케줄러(매일 17:00 KST). SINCE(YYYY-MM-DD)는 배포일 = 백로그 울타리, 없으면 에러 로그 후 no-op. 켜기 전 `eformsign_doc` 자동완료 컬럼 3개 패치(20260808000000) 선적용. 브랜치별 세부 설정은 DB(`system_setting`, `branch:<id>:contract_automation:auto_finalize`)이며 UI 계약서 → 자동화에서 편집 |
| `EFORMSIGN_DOCUMENT_JOBS_ACCEPTING_ENABLED` | 백엔드 env | 문서 잡 큐 수락. 위 스케줄러의 전제 |
| `TENANT_ISOLATION_MODE` | 백엔드 env (`off`/`observe`/`enforce`, 기본 observe) | `observe` → 7일 무위반 → staging `enforce` + auth-e2e/full-flow → production `enforce`. 전환·롤백 모두 env 변경만, 배포 불필요 (`backend/README.md`) |
| `VALKEY_URL` | 백엔드 env | 미설정이면 6시간 eformsign 리컨사일 스윕이 **조용히 스킵**된다 (2026-08-01까지 그랬음). Railway 내부망은 `?family=0` 필요 |
| `MOBILE_SERVICE_RECORD_BASE_URL` | 백엔드 env | 미설정 시 프로덕션 URL. 로컬은 `start:dev` 래퍼가 LAN IP를 주입 |

플래그를 켠 뒤에는 **첫 실행 로그를 본다.** 예: `[Contract Auto Finalize]` 첫 17:00 실행, `[eformsign reconcile]` 스윕 `fetched=` 로그.

---

## 6. 프론트·모바일 배포 (Vercel)

- 저장소에 `vercel.json`이 없다. 어떤 브랜치가 빌드되는지는 **Vercel 프로젝트의 Ignored Build Step** [외부]이 유일한 통제점:
  ```sh
  case "$VERCEL_GIT_COMMIT_REF" in preview|main|legacy-production) exit 1 ;; *) exit 0 ;; esac
  ```
  **`exit 1` = 빌드 진행, `exit 0` = 스킵** (직관과 반대).
- git-linked 프로젝트가 **3개**(`babyjamjam-admin` frontend, `babyjamjam-admin-mobile` mobile, `babyjamjam-admin-legacy`)이고 같은 문자열을 공유한다. 브랜치를 켜고 끌 때 **셋 다** 고친다. API: `PATCH /v9/projects/{name}?teamId=…`의 `commandForIgnoringBuildStep`.
- dev 스코프 preview env var(frontend 19개, mobile 15개)는 **지우지 않는다.** dev 빌드를 되살릴 때 그대로 쓴다.
- `main` 병합 = 프로덕션 자동 배포 (`target: "production"`, 2026-07-28 실측). "수동 promote 필요"는 틀린 기록이었다. 프로덕션이 뒤처져 보이면 배포 방식보다 **`git log origin/main..origin/preview`로 승격 지연부터** 본다.
- Vercel preview URL은 SSO 보호라 직원이 열 수 없다. 외부 공개 페이지는 프로덕션 배포가 유일한 경로.
- 공개돼야 할 페이지·정적 파일은 `mobile/src/middleware.ts`의 `PUBLIC_ROUTES`에 있어야 한다. 누락 시 307로 튕기며 인증 쿠키까지 지운다 (2026-07-28 `/pdf.worker.min.mjs`).
- 반영 확인: Vercel `list_deployments`의 production 타깃 `githubCommitSha`, 또는 `curl -sI https://m.admin.babyjamjam.com/<경로>`.

---

## 7. 환경 변수와 시크릿

- 소스 오브 트루스는 각 체크아웃의 git-ignored `.env*`. 커밋되는 것은 키 매니페스트 `env.tpl` / `env.local.tpl`(시크릿은 `KEY=` 빈 값).
- **변수를 추가·이름 변경·삭제하면 `.env`와 `env.tpl`을 같이 고치고** 사용자에게 `env-backup <file>` 실행을 요청한다. 작업 종료 전 `~/.agents/bin/env-check`가 0으로 끝나야 한다.
- 새 워크트리의 env는 `env-bootstrap`이 형제 워크트리에서 복사한다(1Password 접근 없음). 볼트 읽기는 fresh clone의 `env-restore --all` 한 번뿐.
- 값을 출력·로그·비교하지 않는다. 비교는 `shasum -a 256 | cut -c1-12`.
- 원격 env 조회(`railway variables --kv` 등)는 키와 `NODE_ENV`만 보고 나머지는 redact.
- 프로덕션 백엔드 필수 확인: `NODE_ENV=production`, `JWT_SECRET` SET, `ALLOW_DEV_JWT_SECRET` UNSET, `EFORMSIGN_WEBHOOK_SECRET` SET (2026-07-17 admin 서비스 54개 전부 SET 실측).

---

## 8. 승격(릴리스) 체크리스트

`dev → preview`, `preview → main` PR을 열기 전에 순서대로:

1. `dev` CI 전부 green (`enforce` leg 포함). 조회는 §2-4 방식으로.
2. 신규 migrations ↔ `database-patches.yml` 세 잡 배선 대조 (§3.2-2).
3. 계약 authority 후보는 **패치 전에 §3.2.2의 ALL-writer quiesce·최종 운영 게이트**를 먼저 적용한다. preview/main 직전 두 보고서와 첫 main의 zero-authority 조건을 포함한다. 마이그레이션이 있으면 **먼저** `gh workflow run database-patches.yml --ref dev -f target=<dev|production>` 실행·성공 확인 (§3.3).
4. 새 env 키가 있으면 `env.tpl` 갱신 + 원격 환경(Lightsail·LightNode 호스트 env 둘 다, preview Cloud Run Secret Manager, Vercel env)에 값 추가. 플래그는 아직 OFF.
5. 승격 PR은 merge commit (linear history 룰셋).
6. 배포 완료 확인: 백엔드 `/health/ready` 200 + `deploy Lightsail backend` 잡(장애 중이면 `deploy LightNode fallback backend`)의 tag/digest 일치, `deploy LightNode standby backend`가 같은 tag이거나 superseded(실패 표시라도 `current_tag`/`container_health`를 확인), 프론트 production 배포 sha.
7. 플래그 ON → 첫 실행 로그 확인 (§5).
8. Sentry release/source map 확인 (프로덕션 아티팩트가 바뀐 경우). 백엔드 Sentry는 예외 필터가 처리한 HTTP 5xx(`feature:backend`·`service-records`), Prisma 오류(5xx와 Prisma 404·409, `feature:database-failover`), 문서 잡 실패, 4xx advisory(`feature:http-advisory`, 401 제외 — `http-400-advisories.md`)를 보낸다. 컨트롤러가 응답에 직접 쓰는 오류(health 503, eformsign 수동 복구 거절 등)는 필터를 거치지 않아 보내지 않는다. `SENTRY_DSN`이 설정된 런타임에서만 보낸다. 이벤트 환경은 `SENTRY_ENVIRONMENT`(없으면 `RAILWAY_ENVIRONMENT_NAME`) 값이며 `production`·`preview`만 그대로 쓰고 나머지는 `dev`가 된다. production 알림 규칙은 `production` 이벤트에만 잡힌다. DSN이 없는 런타임의 오류는 로그로 본다.
9. 런치 체크리스트가 있는 기능은 그 문서(예: `docs/plans/2026-09-01-call-inbox-launch-checklist.md`)의 §0~§5를 닫는다.

핫픽스는 `main`에서 분기한 전용 워크트리에서 만들고 `main`으로 PR, 이후 `dev`로 back-merge. `cs` 런처(dev 기준)를 핫픽스에 쓰지 않는다.

---

## 9. 로컬 개발 환경

- 백엔드 `pnpm start:dev` = `backend/scripts/start-dev-lan.mjs` 래퍼. LAN IP를 감지해 `MOBILE_SERVICE_RECORD_BASE_URL`을 주입하고 `nest start --watch`. 포트 3001.
- 프론트 3000, 모바일 3002. 모바일은 무설정(backendBaseUrl 기본 localhost:3001).
- dev Supabase는 `ebiughoiebblasxwgxbe`. eformsign 계정은 환경 공용이라 **로컬 finalize도 실문서를 만든다.**
- 워크트리: 세션은 `dev` 형제 디렉터리의 태스크 워크트리에서 작업한다 (`cs <slug>`). 환경 브랜치(`main`/`preview`/`dev`) 체크아웃에서 직접 편집하지 않는다.

---

## 10. 자주 나는 실수 (리뷰 반려 기준)

1. migrations만 추가하고 `database-patches.yml` 세 잡 배선을 빠뜨림.
2. 코드 먼저 배포하고 DB 패치를 나중에 → 호환 폴백이 가드를 무력화하는 창이 열림.
3. `prisma migrate deploy`를 원격에 실행.
4. `DATABASE_URL=… prisma db execute`로 prod에 적용했다고 믿음 (실제로는 dev에 적용됨).
5. preview를 로컬 개발과 분리된 DB로 전제 (dev DB 공유).
6. dev 호스팅 URL을 전제로 한 설정.
7. Vercel 빌드 브랜치를 프로젝트 하나에서만 변경.
8. `gh run list --commit`으로 "CI 대기중"이라고 보고.
9. preview push의 OIDC 배포 실패를 코드 문제로 재조사.
10. 플래그를 컬럼 패치 전에 ON.
11. 두 런타임(Lightsail과 LightNode, 잔존 Railway 포함)에 동시에 스케줄러 활성화 — 전환 중에는 lease를 쥔 쪽을 먼저 내린다.
14. standby인 Fallback Server에서 스케줄러·잡 워커·Aligo를 켬, 또는 DB identity 게이트를 우회 (장애 runbook의 temporary-active만 예외).
15. Fallback 전환 후 자동으로 돌아올 것이라 가정 (failback은 수동).
12. env 키를 추가하고 `env.tpl`·`env-check`를 빠뜨림.
13. 저장소의 `rollback.sh`를 직접 실행 (retired, 거부됨).

---

## 11. 이 문서를 바꿔야 할 때

- 새 사고가 나면 §10에 항목을 추가하고, 해당 절에 날짜·PR/run 번호와 함께 규칙을 적는다.
- Fallback 컨트롤러가 설치·arm되면 §4.1 "현재 상태"를 갱신한다. `railway.json`·README의 Railway 문구를 정리하면 §4 Railway 절을 삭제한다.
- 워크플로 파일 이름·잡 이름이 바뀌면 §2 표를 같은 커밋에서 갱신한다.
