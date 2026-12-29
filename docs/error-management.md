# Error Management v1.0 적용 현황

기준: https://app.notion.com/p/3d60b049243480e388e3d2e409245e45
추적: BJJ-319. 이 문서는 구현 증거를 기록하며 전체 준수 선언이 아니다.

## 프로젝트 적용 프로필

- 전송: 전환된 HTTP 경계는 RFC 9457 application/problem+json, no-store.
- 코드/스키마/문구: packages/shared/src/errors/problem-details.ts. 공개 필드만 포함하며 backend/vendor/shared-agent는 동일 소스의 CommonJS 빌드다.
- type URI: 이 저장소의 이 문서 앵커. 한번 공개된 식별자의 의미와 URI는 바꾸지 않는다.
- UI 기본 언어: ko-KR. 카탈로그는 ko-KR/en-US를 제공하며 신규 서버 경계는 Accept-Language를 협상한다. 기존 화면의 한국어 표시 정책은 유지한다.
- 업무 시간대: Asia/Seoul. 이 초기 카탈로그는 날짜/수치 params를 허용하지 않으며 추가 시 권한/포맷 검증이 필요하다.
- 입력 검증: GlobalValidationPipe; body/query/path/custom 위치와 JSON Pointer를 보존한다. 기존 validation 400과 webhook 예외는 호환성을 위해 유지한다.
- 재시도: 새 오류 처리 계층은 자동 재시도를 실행하지 않는다. 변경 결과를 확인할 수 없으면 UNKNOWN이고 재실행보다 상태 확인이 우선이다. CHECK_STATUS는 정보이며 임의 URL/코드를 실행하지 않는다.
- 관측: 기존 Sentry 실행 경계 사용. 요청 참조는 서버가 생성해 응답과 진단 맥락에 연결한다. 새 operationId나 traceId를 만들어 업무/분산 추적이 존재한다고 주장하지 않는다.
- 소유 영역: 서버 경계/backend, 공개 계약/shared, 표시/frontend 및 mobile. 운영 보존기간과 알림 설정은 BJJ-317에서 별도 확인한다.

## 호환성 경계

신규 구조화 validation과 예상치 못한 서버 오류부터 변환한다. 등록되지 않은 기존 4xx 업무 예외를 일반 500으로 덮지 않고 기존 경로로 유지한다. 기존 response message/error/statusCode는 구버전 소비자를 위한 별칭이며 새 소비자는 type/code/status를 함께 검증한다.

packages/shared/src/errors/user-error-message.ts의 문자열 기반 번역은 기존 응답 전용 이행 어댑터다. 새 Problem Details는 이 어댑터보다 먼저 런타임 검증한다. 알 수 없는 type/code, 모순된 HTTP 상태, 잘못된 params/actions는 레거시 코드 분기로 우회하지 않는다.

제거 조건: 전체 기능의 서버 오류 코드 전환, 웹/모바일 개별 입력 연결 및 복구 검증, 지원 중인 구버전 소비자 호환 검증을 모두 완료한 뒤 레거시 어댑터와 별칭을 제거한다. 임의 날짜로 제거를 약속하지 않는다.

## 적용한 고객 폼

- 웹 `frontend/src/components/app/clients/ClientFormDialog.tsx`의 dialog/panel과 모바일 `mobile/src/components/app/clients/ClientFormDialog.tsx`의 고객 편집 경로에 적용했다.
- `EM-VAL-02/03`, `EM-UI-01/02/03/06`: 모든 구조화 오류를 각각 표시하고, 이름/연락처는 입력란과 연결한다. 연결되지 않은 항목은 내부 JSON Pointer 대신 공통 공개 라벨로 표시한다. 실제 응답의 요청 ID만 표시한다.
- `EM-FE-02/07`, `EM-RETRY-05`: 입력과 편집 맥락을 유지하며 같은 고객의 재조회로 초기화하지 않는다. 검증된 UNKNOWN 및 비정상 응답/통신 실패의 UNKNOWN 모두 상태 확인을 안내하고 같은 폼 세션에서 재전송을 차단한다.
- `EM-I18N-01`: 공개 필드 오류는 공통 카탈로그, 연결되지 않은 항목 라벨과 상태 확인 안내는 `packages/shared/src/errors/problem-presentation.ts`를 사용한다.
- 이 UI 잠금은 서버 멱등성이나 상태 확인 API의 구현 증거가 아니다. 모바일 기본 `/clients/new` 등록 마법사는 후속 전환에서 같은 오류·입력 보존·재전송 차단을 적용했다. 나머지 화면의 전체 적용 여부는 아래 제한과 구분한다.

## 아직 전체 완료가 아닌 항목

- 등록되지 않은 모든 업무 4xx 오류의 코드 카탈로그 전환과 전수 경로 목록.
- 위 고객 폼 외 모든 화면의 필드별 연결, 초점, 입력 보존 및 지속 상태 UI 검증.
- 모든 외부 연동/비동기 작업의 outcome, 상태 확인, 동시 실행/멱등성/복구 검증.
- 서명된 계약 수정, 발송 응답 유실, 등록 성공 후 발송 실패, 동시 수정, 테넌트 경계의 전체 실환경 회귀.
- Sentry 운영 활성화/보존기간, preview 배포/롤백, production 검증.

## 후속 경로 조사 목록

아래는 후속 전환의 대표 진입점이며 전체 경로 전수 목록이나 결함 확정 목록이 아니다. 기존 상태·중복 방지 구조를 먼저 재사용하며 실제 실패 시나리오로 확인한다.

| 경로 | 후속 확인 범위 |
| --- | --- |
| `mobile/src/app/(shell)/clients/new/page.tsx` | 기본 고객 등록 마법사의 구조화 오류·필드 연결·UNKNOWN 복구 |
| `mobile/src/app/(shell)/contracts/new/page.tsx`, `mobile/src/app/(shell)/contracts/page.tsx` | 기존 headless/fallback 결과와 공통 outcome 연결; 자동 재실행 안전성은 별도 입증 |
| `backend/interface/controllers/eformsign-doc.controller.ts` | 기존 `ok/reason/failedStep/fallbackHint` 및 작업 조회 응답의 호환 전환 |
| `backend/interface/controllers/message-delivery.controller.ts` | 기존 부분 발송·자동 재전송 제한의 의미를 보존한 공통 모델 연결 |
| `backend/application/services/eformsign-document-job.service.ts`, `backend/application/services/eformsign-document-job-worker.service.ts` | 기존 claim/reconcile/retry-exhausted 상태와 공개 오류·운영 관측 연결 |
| `mobile/src/hooks/usePushNotification.ts`, `mobile/src/hooks/use-message-templates.ts`, `mobile/src/hooks/useClients.ts` | 정상 빈 결과와 조회 실패·예상치 못한 응답 형식의 구분 |

## 검증 기록

- 공통 HTTP 계약: backend 집중 테스트 45개, shared problem/proxy/route 테스트 41개 및 backend 타입 검사 통과. 실제 Nest HTTP 테스트에서 검증 거절은 변경 0회, 정상 요청은 변경 1회, 부수 효과 후 오류는 UNKNOWN임을 확인했다. 실제 DB 연결이나 외부 발송을 사용한 테스트가 아니다.
- UI 통합 `4c3bc1f2e`: 웹 전체 216개 suite / 1,375개 test, 모바일 전체 219개 suite / 1,365개 test 통과. 뒤이어 웹의 구조화 UNKNOWN 회귀 1개를 추가했고 해당 파일 4개 test를 통과했다.
- 로컬 브라우저: 웹 고객 등록 panel과 모바일 dashboard 고객 편집에서 두 필드 오류/요청 ID/요약 초점/필드 링크/입력 보존을 확인했다. UNKNOWN 후 입력·단계를 변경해도 저장이 잠겨 있고 합성 백엔드 요청 횟수가 1회임을 확인했다. 고립된 로컬 합성 서버를 사용했으며 실제 고객/DB/문자 발송은 변경하지 않았다.
- 공통 계약 독립 Sol 검수: `01939ec04`에서 SHIP. 기존 문구 단계와 UI 단계의 별도 검수는 쿠키 차단, 내부 필드명 표시, 공통 복구 안내 보완을 요구했으며 최종 통합 재검수 결과는 아래에 기록한다.

- 최종 통합 `72ce5d3c6`: 웹 전체 216 suite / 1,376 test, 모바일 전체 219 suite / 1,365 test, shared 21 suite / 244 Jest test + 76 Node test 통과. shared/web/mobile 타입 검사와 UI architecture gate 통과. 공통 민감정보 정책은 auth_token, refresh_token, Cookie, Set-Cookie 및 접힌 다중 쿠키 헤더를 검사하며 진단 로그도 같은 정책으로 마스킹한다 (`EM-SEC-01`).
- 최신 dev `ec85e6265`(메시지 템플릿 목록 변경) 통합 후 웹 217 suite / 1,386 test, 웹 타입 검사 및 UI gate 통과. UI 기준 충돌은 기존 35개 경고의 소스가 동일함을 대조한 뒤 줄 위치만 맞췄다. backend/mobile/shared 오류 처리 코드는 이 동기화에서 변경하지 않았다.
- 의존성 변경은 없으며 기존 의존성 감사에는 critical 2 / high 7 / moderate 8 / low 1 항목이 남아 있다. 이번 오류 처리 변경이 해당 취약점을 해결했거나 실제 악용 가능성을 입증한 것은 아니다.

위 미완료 목록은 전체 규격 준수 선언과 구분한다.

## 2026-09-14 EM v1.0 규격 매핑 마감

Notion MCP(OpenCode)로 EM v1.0 규격 원문을 수집해 `docs/error-management-spec-catalog.md`로 기록했다(`bd8ddf4c9`; 97 ID / 20 그룹 GOV…CHANGE, 강도 라벨 보존). 이 파일은 매핑 기준 사본이며 준수 주장이 아니다 — EM-GOV-04에 따라 준수는 코드·테스트 증거로만 판정한다. 이어 read-only scout 11배치(backend 294 / frontend 272 / mobile 238 / 부속)로 inventory 797개 owner 행과 부속 10건을 EM ID에 매핑했다: `mapped 761 / exempt 36`, `docs/error-management-inventory.json`의 `spec_mapping` 블록과 행별 `spec_ids`·`spec_mapping_note`·`spec_mapping_status`로 기록했다.

검증: 배치별 행 커버리지 61/61·75/75·75/75·83/83·68×4·80×2·78/78 = 797/797, 매핑 ID 전량이 97-set에 포함됨을 대조했고 중복 출력 1건을 길이 기준으로 정리했다. Task1.1의 dispatch 계약(Audit: SELF)에 따라 main이 대조·검증으로 마감했다. `status: inventory-complete; spec-mapped-em-v1`, `semantic_inventory_complete: true`이며 `source_manifest`·`review_batches`·`verified_findings`·기존 mixed-format은 불변이다.

EM-CAT 코드 정렬 검토(2026-09-14): EM-CAT-01은 코드가 카탈로그에 등록된 식별자일 것을 요구하고 예시로 `CONTRACT_ALREADY_SIGNED`, `CUSTOMER_PHONE_DUPLICATE`, `ASSIGNMENT_OVERLAP`을 든다(예시는 강제가 아님). EM-CAT-03은 배포된 코드의 의미 변경·재사용을 금지한다. 검토 결과 `CLIENT_*`/`EMPLOYEE_*` 10개 코드는 카탈로그·vendor·문서에 등록되어 있어 EM-CAT-01을 충족하고, 업무 원인 기준 분리와 식별자 미포함(EM-CAT-02)도 만족한다. 예시 대응은 `CUSTOMER_PHONE_DUPLICATE` ≈ `CLIENT_PHONE_ALREADY_REGISTERED`, `CONTRACT_ALREADY_SIGNED`는 기존 등록 코드, `ASSIGNMENT_OVERLAP`은 Phase 4b 배정 충돌 신규 코드에 우선 검토한다. 개명하지 않고 잠정 표기를 해제해 등록 코드로 확정한다(공개 식별자 안정성 우선). 위 미완료 목록의 후속 phase(4b/4c/5~11)·실환경 검증·dev 병합·배포는 계속 열려 있다.

## 외부 문자 결과 해석 근거

[알리고 공식 SMS API 문서](https://smartsms.aligo.in/smsapi.html)의 `result_code`는 API 수신 결과이고 `success_cnt`/`error_cnt`는 요청 성공/실패 건수다. 따라서 접수 결과를 최종 배달 완료라고 표현하지 않는다. 음수 결과 코드의 실패 응답은 건수 필드가 없을 수 있으며, 성공 응답의 건수 모순·형식 오류는 미처리로 단정하지 않는다.

## 후속 전환 검증 · 2026-09-09

- 최신 `dev`의 메시지 템플릿 입력 보존 변경을 `a815224dd`에 통합했다. 웹 218 suite / 1,393 test, 타입 검사와 UI architecture gate 통과. 충돌한 이전 편집기는 새 공통 편집기를 재노출하고 안전한 오류 문구 처리를 실제 소유 컴포넌트로 옮겼다.
- `EM-OBS-01/02/03`, `EM-SEC-01`: 공통 HTTP 및 Prisma 경계가 공개 응답의 등록 코드와 확인된 outcome을 Sentry에 전달한다. `error.code`는 공개 카탈로그의 허용 값만 기록하며 요청 ID는 무제한 태그가 아닌 `requestReference` context로 유지한다. 새로운 보고 경계나 중복 capture를 추가하지 않는다. 잘못된 공개 계약이 500 응답으로 정규화되면 그 최종 상태로 기록한다.
- 이 관측 연결은 오류 코드/결과/요청 참조의 일치 및 태그 정화 테스트를 포함해 32개 테스트와 backend 타입·대상 lint 검사를 통과했다. 실제 Sentry 수신·보존기간·알림 설정의 운영 검증은 별도이며 이 결과로 완료를 주장하지 않는다.
- `7121518f2` 통합: backend 352 suite / 4,927 passed / 37 skipped, mobile 224 suite / 1,404 test, shared 21 suite / 251 Jest test + 76 Node test 통과. backend/mobile 타입 검사와 UI architecture gate 통과. 이 기록은 이후 수정의 검증을 대신하지 않는다.
- 모바일 등록 마법사는 구조화 오류 요약·필드 초점·입력 보존 및 UNKNOWN/PARTIALLY_APPLIED 재전송 차단을 적용했다. 합성 로컬 브라우저에서 두 필드 오류, 실제 입력 이동, 단계 변경 뒤 입력 유지, UNKNOWN 뒤 변경 요청 1회를 확인했다.
- 알림·고객·메시지 템플릿 조회는 정상 빈 결과와 비정상 응답/조회 실패를 구분하고 이전 데이터가 있는 실패를 화면에 표시한다.
- 독립 검토에서 문자 거절 뒤 예약 재시도, 일부 접수 뒤 전체 수신자 재발송, 재시도 응답의 느슨한 성공 판정이 발견됐다. 세 항목은 `4aa424532`에서 수정했고, 통합 `fb9d0d2f9`의 독립 Sol 재검수에서 해당 SMS 수정 범위 SHIP/HIGH를 받았다. backend 전체 353 suite / 4,954 passed / 37 skipped 및 타입 검사·빌드 통과.
- 계약 생성/완료/삭제/영수증 요청은 확인되지 않은 결과의 반복 실행을 막고 입력·오류·요청 참조를 유지한다. 계약 생성은 이미 확인된 고객을 보존하며 결과 불명 뒤 고객 삭제나 강제 재발송을 실행하지 않는다. 서명 창을 닫은 사실만으로 미처리라고 판단하지 않는다.
- 문자 작성 화면은 동일 제출에 안정적인 멱등성 키를 사용하고, UNKNOWN/PARTIALLY_APPLIED 뒤 내용 변경만으로 다시 보내지 않는다. 성공 응답은 실제 제출 수신자 수와 일치하는 정수 건수 및 오류 0건을 요구한다.
- 로컬 JSON/Zod 검증 실패는 실제 외부 요청 전 거절이므로 VALIDATION_FAILED/NOT_APPLIED와 생성한 요청 ID를 반환한다. 여러 오류·안전한 JSON Pointer·공개 문구를 유지하고 입력값·사용자 정의 내부 오류 문구는 노출하지 않는다. 모바일 고객 수정의 nullable primaryEmployeeId 호환성을 보완했다.
- 후속 UI/로컬 검증 통합: 모바일 226 suite / 1,442 test, shared 21 suite / 255 Jest test + 76 Node test 통과. 웹 218 suite 중 이전 형식의 두 테스트를 보정했고 해당 33개 테스트를 재검증했다(나머지 216 suite 통과). 웹·모바일 배포용 빌드 통과. 모바일 빌드는 외부 서비스 없이 localhost API 주소를 명시했다. UI architecture 위반의 파일별 종류와 수량은 동일하며 위치만 재정렬했다.
- 이 UI 잠금은 현재 화면 세션에만 적용되며 서버의 영속적인 멱등성 보장으로 해석하지 않는다. UI/로컬 검증 독립 검토에서 필수 enum/literal/union 누락의 분류 오류 1건을 발견해 `5e68c4a85`에서 수정했다. shared 21 suite / 258 Jest test + 76 Node test 및 타입 검사 통과, 해당 수정의 독립 Sol 검수 SHIP/HIGH로 기존 지적을 모두 해소했다. 이 검수는 선언된 단계별 변경 범위에 한정한다.

## 공개 오류 코드

각 식별자는 공유 카탈로그의 HTTP 상태와 문구로 검증한다. 아래는 식별자 앵커이며 복구 행동을 보장하지 않는다.

### request-invalid

`REQUEST_INVALID`

### validation-failed

`VALIDATION_FAILED`

### auth-required

`AUTH_REQUIRED`

### access-denied

`ACCESS_DENIED`

### receipt-template-unavailable

`RECEIPT_TEMPLATE_UNAVAILABLE`

### message-sender-not-approved

`MESSAGE_SENDER_NOT_APPROVED`

### resource-not-found

`RESOURCE_NOT_FOUND`

### request-conflict

`REQUEST_CONFLICT`

### method-not-allowed

`METHOD_NOT_ALLOWED`

### request-expired

`REQUEST_EXPIRED`

### payload-too-large

`PAYLOAD_TOO_LARGE`

### media-type-unsupported

`MEDIA_TYPE_UNSUPPORTED`

### request-rate-limited

`REQUEST_RATE_LIMITED`

### internal-error

`INTERNAL_ERROR`

### dependency-unavailable

`DEPENDENCY_UNAVAILABLE`

### upstream-invalid-response

`UPSTREAM_INVALID_RESPONSE`

### upstream-timeout

`UPSTREAM_TIMEOUT`

### contract-already-signed

`CONTRACT_ALREADY_SIGNED`

### client-service-period-invalid

`CLIENT_SERVICE_PERIOD_INVALID`

### client-service-period-uncomputable

`CLIENT_SERVICE_PERIOD_UNCOMPUTABLE`

### client-duration-out-of-range

`CLIENT_DURATION_OUT_OF_RANGE`

### client-duration-needs-service-period

`CLIENT_DURATION_NEEDS_SERVICE_PERIOD`

### client-service-status-invalid

`CLIENT_SERVICE_STATUS_INVALID`

### client-area-unavailable

`CLIENT_AREA_UNAVAILABLE`

### client-retention-blocked

`CLIENT_RETENTION_BLOCKED`

### client-session-cut-fields-locked

`CLIENT_SESSION_CUT_FIELDS_LOCKED`

### client-phone-already-registered

`CLIENT_PHONE_ALREADY_REGISTERED`

### employee-phone-already-registered

`EMPLOYEE_PHONE_ALREADY_REGISTERED`

### employee-active-assignment-blocked

`EMPLOYEE_ACTIVE_ASSIGNMENT_BLOCKED`

### employee-assignment-not-eligible

`EMPLOYEE_ASSIGNMENT_NOT_ELIGIBLE`

### service-record-write-target-changed

`SERVICE_RECORD_WRITE_TARGET_CHANGED`

### employee-schedule-overlap

`EMPLOYEE_SCHEDULE_OVERLAP`

### schedule-retention-blocked

`SCHEDULE_RETENTION_BLOCKED`

### service-record-planned-date-unavailable

`SERVICE_RECORD_PLANNED_DATE_UNAVAILABLE`

### invalid-schedule-date

`INVALID_SCHEDULE_DATE`

### all-sessions-submitted

`ALL_SESSIONS_SUBMITTED`

### request-already-pending

`REQUEST_ALREADY_PENDING`

### request-not-pending

`REQUEST_NOT_PENDING`

### schedule-date-not-postponed

`SCHEDULE_DATE_NOT_POSTPONED`

### request-stale

`REQUEST_STALE`

### schedule-change-uncomputable

`SCHEDULE_CHANGE_UNCOMPUTABLE`

### service-record-finalized

`SERVICE_RECORD_FINALIZED`

### service-record-start-date-locked

`SERVICE_RECORD_START_DATE_LOCKED`

### service-record-end-date-before-locked-session

`SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION`

### client-end-date-change-stale

`CLIENT_END_DATE_CHANGE_STALE`

### client-end-date-change-decision-required

`CLIENT_END_DATE_CHANGE_DECISION_REQUIRED`

### client-end-date-not-service-day

`CLIENT_END_DATE_NOT_SERVICE_DAY`

### client-end-date-session-count-mismatch

`CLIENT_END_DATE_SESSION_COUNT_MISMATCH`

### service-record-end-date-required

`SERVICE_RECORD_END_DATE_REQUIRED`

### service-record-duration-required

`SERVICE_RECORD_DURATION_REQUIRED`

### service-record-duration-cannot-decrease

`SERVICE_RECORD_DURATION_CANNOT_DECREASE`

### client-assignment-required

`CLIENT_ASSIGNMENT_REQUIRED`

### document-provider-mismatch

`DOCUMENT_PROVIDER_MISMATCH`

### client-service-terminated

`CLIENT_SERVICE_TERMINATED`

### eformsign-credentials-server-only

`EFORMSIGN_CREDENTIALS_SERVER_ONLY`

### eformsign-provider-operation-server-only

`EFORMSIGN_PROVIDER_OPERATION_SERVER_ONLY`

### invalid-customer-phone

`INVALID_CUSTOMER_PHONE`

### invalid-provider-phone

`INVALID_PROVIDER_PHONE`

### document-dispatch-in-progress

`DOCUMENT_DISPATCH_IN_PROGRESS`

### document-lock-unavailable

`DOCUMENT_LOCK_UNAVAILABLE`

### document-lock-lost

`DOCUMENT_LOCK_LOST`

### duplicate-pending-document

`DUPLICATE_PENDING_DOCUMENT`

### dispatch-already-accepted

`DISPATCH_ALREADY_ACCEPTED`

### dispatch-uncertain

`DISPATCH_UNCERTAIN`

### remote-document-unconfirmed

`REMOTE_DOCUMENT_UNCONFIRMED`

### document-local-persist-failed

`DOCUMENT_LOCAL_PERSIST_FAILED`

### document-dispatch-failed

`DOCUMENT_DISPATCH_FAILED`

### document-finalize-in-progress

`DOCUMENT_FINALIZE_IN_PROGRESS`

### eformsign-terminal-failure

`EFORMSIGN_TERMINAL_FAILURE`

### document-finalize-unconfirmed

`DOCUMENT_FINALIZE_UNCONFIRMED`

### document-finalize-failed

`DOCUMENT_FINALIZE_FAILED`

### contract-end-date-before-start

`CONTRACT_END_DATE_BEFORE_START`

### pending-approval

`PENDING_APPROVAL`

### account-rejected

`ACCOUNT_REJECTED`

### account-profile-incomplete

`ACCOUNT_PROFILE_INCOMPLETE`

### no-accessible-branch

`NO_ACCESSIBLE_BRANCH`

### auth-reset-token-invalid

`AUTH_RESET_TOKEN_INVALID`

### auth-reset-token-expired

`AUTH_RESET_TOKEN_EXPIRED`

### auth-reset-token-used

`AUTH_RESET_TOKEN_USED`

### holiday-name-required

`HOLIDAY_NAME_REQUIRED`

### holiday-not-weekday

`HOLIDAY_NOT_WEEKDAY`

### holiday-date-in-past

`HOLIDAY_DATE_IN_PAST`

### holiday-year-unsupported

`HOLIDAY_YEAR_UNSUPPORTED`

### holiday-already-public

`HOLIDAY_ALREADY_PUBLIC`

### holiday-not-public

`HOLIDAY_NOT_PUBLIC`

### holiday-override-exists

`HOLIDAY_OVERRIDE_EXISTS`

## 2026-12-07 계약 없는 본인부담금 영수증 거절 코드 등록

`POST /receipt-links/standalone`에서 재사용할 발송 요청이 없고 지점 양식을 사용할 수 없으면 `RECEIPT_TEMPLATE_UNAVAILABLE`을 반환한다. 사전 발신번호 승인 확인에서 거절되면 `MESSAGE_SENDER_NOT_APPROVED`를 반환한다. 두 코드 모두 HTTP 403을 유지한다. 지점이 없거나 비활성인 경우와 트랜잭션에서 발행 지점을 재확인하지 못한 경우에는 `ACCESS_DENIED`를 유지한다. 발신번호 승인 서비스의 다른 호출에는 영향이 없다. HTTP 400의 `MISSING_RECEIPT_FIELDS`와 `INVALID_RECEIVED_DATE`는 공유 카탈로그에 등록하지 않으며, 확인할 항목을 안내하는 한국어 `detail`에 고객 정보의 실제 값은 넣지 않는다. 잘못된 고객·요청 ID이거나 검증에서 거절됐지만 안내할 고객 항목이 없으면 `MISSING_RECEIPT_FIELDS` 코드만 반환한다. 양식 등록 절차는 [운영 가이드](standalone-receipt-template-provisioning.md)를 참고한다.

## 2026-09-17 auth 계정 상태·재설정 링크 코드 등록 (BJJ-319 phase 6d2)

이미 공개 식별자로 운영되던 auth 코드 7종을 공유 카탈로그에 등록했다(EM-CAT-03: 기존 식별자 의미 유지, ko/en 문구 신규 — ko 문구는 해요체): 계정 상태 4종 `PENDING_APPROVAL`·`ACCOUNT_REJECTED`·`ACCOUNT_PROFILE_INCOMPLETE`·`NO_ACCESSIBLE_BRANCH`(모두 403; 웹·모바일 로그인 오류 모달이 `authError=` 코드로 분기하던 식별자)와 재설정 링크 3종 `AUTH_RESET_TOKEN_INVALID`·`AUTH_RESET_TOKEN_EXPIRED`·`AUTH_RESET_TOKEN_USED`(모두 400; `packages/shared/src/auth/reset-password-errors.ts`가 코드로 문구를 고르던 식별자). 등록으로 로그인·리프레시 경로의 `{code, message}` 레거시 본문이 `mapHttpProblem`의 problem+json 전환 대상이 되며, `sendProblemResponse`의 statusCode/message/error 호환 별칭은 유지된다. `message`와 `error`를 코드·문구로 읽던 BFF(로그인 actions의 `data.code`, 프록시·미들웨어의 `AUTH_REFRESH_REPLAY_CONCURRENT`)는 `code`가 보존되므로 영향이 없다. 로컬 전용 코드(`AUTH_REFRESH_*`, `AUTH_SESSION_REVOKED`)는 카탈로그에 넣지 않고 본문 멤버만 계약 형태로 전환했다(비카탈로그 4xx는 기존처럼 레거시 직렬화 경로를 유지). 같은 단위에서 auth.service·auth-session.service·user.service·ai-chat.service의 나머지 원시 throw를 등록 코드 본문으로 전환했고, 감사 배선 불변식(내부 신호)과 ai-chat 확인 서비스 미구성 신호는 plain Error로 남겼다.

## 2026-09-16 finalize envelope 가산 계약 (BJJ-319 phase 5-4b)

headless 문서 완료(`POST /eformsign-docs/finalize-headless`)의 `ok:false` 응답에 등록 코드·업무 결과·복구 안내를 **가산**했다(EM-CHANGE-01/04 호환, 5-4a 발송 envelope과 동형): 기존 `{ok:false, reason, fallbackHint, dispatchIntentId?, failedStep?, durationMs}` 필드는 바이트 동일하게 유지되고 `code`(등록 ProblemCode)·`outcome`(ProblemOutcome)·`recovery`(`{action, retry:{mode}}`)만 추가됐다. 결과는 업무 결과(EM-STATE-01)이므로 엔드포인트는 계속 201 `{ok:false}`로 응답하며, `fallbackHint` 로직(전송 시도 전에만 `iframe`)과 성공 응답(`{ok:true, completed}` — advanced `completed:false` 포함)은 그대로다.

이유 토큰과 코드는 1:1 대응이고 `reason`은 호환 별칭으로 남는다(EM-CAT-03 의미 유지): `operation_in_progress`→`DOCUMENT_FINALIZE_IN_PROGRESS`(409)·`operation_lock_unavailable`→`DOCUMENT_LOCK_UNAVAILABLE`(503)·`operation_lock_lost`→`DOCUMENT_LOCK_LOST`(409)·`authorization_denied`→`ACCESS_DENIED`(403)·`dispatch_already_accepted`→`DISPATCH_ALREADY_ACCEPTED`(409)·`dispatch_uncertain_manual_reconciliation_required`→`DISPATCH_UNCERTAIN`(502). 거절(락·진행중·권한)은 `NOT_APPLIED`+`NONE`, 이미 접수·불확실 클레임은 `UNKNOWN`+`CHECK_STATUS`다. 공급자 결과 분기는 벤더 상태로 판정한다: 확정 종료(`eformsign_terminal_failure`)는 `EFORMSIGN_TERMINAL_FAILURE`(502, `FAILED`+`NONE`), pending·판독 불가(sdk 성공 미제출 포함)는 `DOCUMENT_FINALIZE_UNCONFIRMED`(502, `UNKNOWN`+`CHECK_STATUS`)다. 전송 시도 전 공급자 실패(`fallbackHint:"iframe"`)와 catch 분기의 sanitized 공급자/인프라 실패는 `DOCUMENT_FINALIZE_FAILED`(502, `NOT_APPLIED`+`NONE`)이고 이 분기들의 `fallbackHint` 조건(`sendWasAttempted ? manual_check : iframe`)은 변경하지 않았다. 완료 종료일이 계약서가 적은 시작일보다 빠르면(리뷰 수정, 2026-12-29) 옵션 생성 단계에서 전송 전에 거절하고 `end_date_before_contract_start`→`CONTRACT_END_DATE_BEFORE_START`(409, `NOT_APPLIED`+`NONE`)로 응답한다. 이 거절은 `fallbackHint:"iframe"`(전송 전 실패)를 유지하고, 워커는 이 reason을 재시도 없이 즉시 작업 실패(`last_error_code` = `END_DATE_BEFORE_CONTRACT_START`)로 처리하며 `active_key`를 풀어 고친 종료일의 새 제출이 새 작업이 되게 한다(자동 완료 작업도 시도 한도에 이른 마지막 시도에서 키를 푼다. 시도 횟수는 그대로 소진돼 자동 실행은 멈춘다). 직원 알림·팝업·작업 상세는 원인을 한국어로 보여 주고, 직원 작업은 복구 창(처리됨으로 표시하고 계약서 열기)으로 이어진다. 또한 동기 라우트는 `ok:false` 본문 대신 같은 코드의 409 problem으로 답한다. `recovery.retry.mode`는 항상 `NEVER`이며 자동 재전송은 없다(EM-RETRY-06). ko 문구는 웹 finalize UI가 해당 reason에 이미 표시하던 문장을 detail로 재사용했고(진행중 1·종료 1·미확인 fallback 1), title과 en-US 문구, 그리고 UI 문구가 없는 `DOCUMENT_FINALIZE_FAILED`의 ko 문구는 이번에 신규 작성했다. 소비자(web/mobile) 채택은 5-4c에서 다룬다.

## 2026-09-16 dispatch envelope 가산 계약 (BJJ-319 phase 5-4a)

headless 문서 발송(`POST /eformsign-docs/dispatch-headless`)의 `ok:false` 응답에 등록 코드·업무 결과·복구 안내를 **가산**했다(EM-CHANGE-01/04 호환): 기존 `{ok:false, reason, fallbackHint, remoteDocumentId?, existingDocumentId?, dispatchIntentId?, failedStep?, durationMs}` 필드는 바이트 동일하게 유지되고 `code`(등록 ProblemCode)·`outcome`(ProblemOutcome)·`recovery`(`{action, retry:{mode}}`)만 추가됐다. ambiguous/partial 결과는 HTTP 오류가 아니라 업무 결과(EM-STATE-01)이므로 엔드포인트는 계속 201 `{ok:false}`로 응답하며, `fallbackHint`·문서 ID 복구 프로토콜(iframe 게이트, adopt, manual_check)은 그대로다.

이유 토큰과 코드는 1:1 대응이고 `reason`은 호환 별칭으로 남는다(EM-CAT-03 의미 유지): `invalid_customer_phone`→`INVALID_CUSTOMER_PHONE`(400)·`invalid_provider_phone`→`INVALID_PROVIDER_PHONE`(400)·`operation_in_progress`→`DOCUMENT_DISPATCH_IN_PROGRESS`(409)·`operation_lock_unavailable`→`DOCUMENT_LOCK_UNAVAILABLE`(503)·`operation_lock_lost`→`DOCUMENT_LOCK_LOST`(409)·`duplicate_pending_document`→`DUPLICATE_PENDING_DOCUMENT`(409)·`dispatch_already_accepted`→`DISPATCH_ALREADY_ACCEPTED`(409)·`dispatch_uncertain_manual_reconciliation_required`→`DISPATCH_UNCERTAIN`(502)·`remote_unconfirmed`→`REMOTE_DOCUMENT_UNCONFIRMED`(502)·`local_persist_failed`→`DOCUMENT_LOCAL_PERSIST_FAILED`(502). 사전 검증·중복·락·진행중 거절은 `NOT_APPLIED`+`NONE`, 이미 접수·불확실·원격 미확인은 `UNKNOWN`+`CHECK_STATUS`, 로컬 저장 실패는 `PARTIALLY_APPLIED`+`CHECK_STATUS`다. catch 분기의 sanitized 공급자/인프라 실패는 `DOCUMENT_DISPATCH_FAILED`(502, `NOT_APPLIED`+`NONE`)이고, 이 분기에서 이유가 이미 등록 코드(가드 거절)면 그 코드를 그대로 유지한다. `recovery.retry.mode`는 항상 `NEVER`이며 재발송 자동 재시도는 없다(EM-RETRY-06). 성공 응답과 finalize envelope(5-4b)·작업 워커 판정(`isAmbiguous`)은 변경되지 않았다. ko 문구는 웹·모바일이 해당 reason에 이미 표시하던 문장을 detail로 재사용했고(고객·제공인력 연락처 검증 2종은 표시 문구가 없어 신규 작성), title과 en-US 문구는 이번에 신규 작성했다.

## 2026-09-15 eformsign tombstone 코드 등록·전환 (BJJ-319 phase 5-3a)

두 배포 식별자(`EFORMSIGN_CREDENTIALS_SERVER_ONLY` · `EFORMSIGN_PROVIDER_OPERATION_SERVER_ONLY`)를 공유 카탈로그에 410으로 등록하고(EM-CAT-03: 기존 식별자 의미 유지, ko/en 문구 신규), 양 컨트롤러의 레거시 tombstone 7곳(`eformsign-doc.controller.ts` access-token/refresh-token 2곳, `eformsign.controller.ts` generate-signature/access-token/refresh-token/generate-document/generate-staff-document 5곳)을 `GoneException(codeOnlyProblemBody(...))`로 전환했다. 영문 `error` 필드 원문은 제거됐고, HTTP 상태·경로·메서드 시그니처는 그대로다. 등록된 코드는 `mapHttpProblem`이 catalog 문구의 problem+json으로 변환하며, 구버전 호환 별칭(statusCode/message/error)은 `sendProblemResponse`가 그대로 유지한다. 웹·모바일 BFF tombstone 라우트는 백엔드를 프록시하지 않고 자체 Next측 410 `{code}` 본문을 author하므로 이번 변경 대상이 아니며, 백엔드 `error` 필드를 소비하는 BFF는 없다(프론트 `lib/api/client.ts`의 `error` 읽기는 자체 응답의 "Authentication required." 접두사 확인뿐). envelope(ok/reason) 전환(5-4)과 `eformsign.controller`의 나머지 raw 본문(5-3b)은 여전히 후속이다.

## 2026-09-22 Task 9.1 — 전체 실패 시나리오·누락 방지 검사 (BJJ-319 phase 9.1)

### Inventory 전수 감사 (evidence)

797개 owner 행 전수 대조: `classification`·`reason` 결측 0, `path`/`root` 결측 0. 분류 히스토그램: migrated 509 · no-direct-error-boundary 282 · approved-exception 5 · removed 1 — **legacy 0**. `followup_task`는 28행이 참조(4.1=21, 6.1=5, 5.1=1, 7.1=1)하며 모두 완료 task의 증거 소속 기록이고 미해결 항목 0. spec 매핑: mapped-em-v1 761 / exempt 36, `spec_mapping_status` 결측 0.

**이상 발견(9.1에서 시정):** branch-system-template 기능(컨트롤러 1 + BFF 4, 2026-09-10 `99ab404d0`/`373e7e5e1`/`f6eb86ecc`/`1a8294421`)과 `backend/application/utils/problem-bodies.ts`(4.1 헬퍼)가 1.1 스캔 창구 밖이라 owner 행이 없었다. 9.1에서 6행을 추가해 미분류를 0으로 복원했고(총 803행), 컨트롤러의 레거시 403 문자 본문과 로컬 전용 `BRANCH_CONTEXT_CHANGED` 409는 호환성 경계(L20)에 근거한 approved-exception으로 기록했다. `BRANCH_CONTEXT_CHANGED`의 카탈로그 등록 여부는 별도 gap-report 의사결정으로 carried(아래).

### 이행 어댑터 전수 사용처 (제거 금지 — 완료 판정: 소비자·webhook 호환 검증 후)

| 어댑터 (inventory 행) | 지원 소비자 | 비고 |
| --- | --- | --- |
| `packages/shared/src/errors/user-error-message.ts` (approved-exception, verify-only) | 직접 import: shared 내부(`route-utils.ts`, index 재노출) + FE 1 화면(`ClientFormDialog.tsx`) + MO 12 파일(등록 마법사·직원 화면·메시지 작성·`api-error-mapper.ts`·`useEmployees.ts` 등) + 테스트 다수 | problem-contract 우선 검증 후 레거시 입력을 한국어 sanitized 메시지로 번역. 단일 승인 레거시 브리지 |
| `packages/shared/src/errors/api-error-message.ts` (approved-exception, verify-only) | `getApiErrorMessage`: FE 테스트 3곳이 소비(런타임 직접 소비 0), `getConflictPayload`: FE/MO `app/api/employees/route.ts` 2곳 | user-error-message 위임 래퍼. `KOREAN_ERROR_MESSAGES` 외부 소비자 0(user-error-message 내부 전용) |
| `packages/shared/src/api/route-utils.ts` (approved-exception) | FE BFF 142 라우트 + MO BFF 124 라우트 (266파일 import) | problem-contract-first 공유 경계 툴킷; legacy 401 기본값과 UPSTREAM_ERROR 헬퍼는 미전환/비직접 라우트 호환용 carried |
| `backend/application/utils/problem-bodies.ts` (9.1 신규 등록, approved-exception verify-only) | backend usecase/service/controller의 problem throw 전반 | 서버측 유일 sanctioned problem-body 빌더. 9.1 intake gate가 미등록 상태를 발견해 등록 |

### 알려진 원인의 500 / 빈 성공 변환 = 0 검증

`packages/shared/scripts/raw-error-intake-gate.mjs --report`(결정론적 스캔)로 잔여 원시 500 문과 실패→빈 성공 catch를 전수 나열했다.

- 원시 500 후보 3건 모두 승인 상태: `eformsign.controller.ts` L68/L72는 sanitized 공급자/불명 오류 전달로 boundary가 problem+json(INTERNAL_ERROR/UPSTREAM_*)으로 변환하며 본문 원문은 유출되지 않음(문제 경계 스푸핑 테스트로 검증), `receipt-link.controller.ts` L91은 423 잠금의 레거시 `{reason, lockedUntil}` 계약 유지(gap G-01 문서화). 카탈로그 없이 아는 업무 원인이 문자열 500 본문으로 남는 곳은 0.
- 실패→빈 성공: `frontend/src/hooks/usePushNotification.ts`의 `fetchNotifications`/`fetchUnreadCount`가 조회 실패를 `[]`/`0`으로 삼키던 실제 결함을 발견하고 모바일 행과 동일하게 수정(빨강-먼저 테스트 포함). 나머지 14건은 로컬 능력/베스트에포트 의미론(storage 부재, 미구독, 세션 정책, 관측 텔레메트리 저하, 로컬 계산 null 계약)으로 업무 조회의 빈 성공 변환이 아니어서 유지한다.

### 새 원시 오류 유입 gate

`packages/shared/scripts/raw-error-intake-gate.mjs` + `raw-error-intake-gate.test.mjs`(shared `pnpm test`의 `node --test scripts/*.test.mjs`에 자동 편입). 스캔 루트와 원시 패턴을 inventory 자체(`source_roots`, `method.patterns.raw_http_exception`)에서 파생해 경로 이중 관리를 없앴다. 실패 규칙은 하나: inventory 미등록 런타임 파일에서 원시 예외 패턴 적발 시 실패(신규 원시 오류는 전환 또는 inventory 등록 강제). 원시 500/빈 성공 나열은 판단이 반구조적이므로 report-only로 남긴다. HEAD 기준 2,036파일 스캔, 위반 0.

### 필수 시나리오 증거 대조 (계획 표 L192-202)

| # | 시나리오 | 증가 증거 (suite/spec) | 상태 |
| --- | --- | --- | --- |
| 1 | 필수값 2개 이상 누락, enum/literal/union 누락 | `backend/infrastructure/filters/problem-http.integration.spec.ts` "returns both missing fields…", `packages/shared/src/errors/problem-details.test.ts` "rejects mismatched or unknown values"/"malformed pointers, field codes, locations, actions, retry modes", 웹/모바일 고객 폼 필드 연결 테스트(6.x 기록) | PASS |
| 2 | HTML·빈 본문·잘못된 JSON·미등록 type/code/action | `problem-details.test.ts` "safe read messages for empty, HTML…", MADE_UP code/공격 type 거절 테스트, `problem-proxy.test.ts` "does not route mismatched identifiers…", FE/MO `route-utils.test.ts` invalid-JSON | PASS |
| 3 | 고객 등록 성공·발송 실패 (7.1) | `backend/test/services/sms-trigger-delivery.service.spec.ts` CLIENT_WELCOME 계약·템플릿 실패 fail-closed·사전-저장 실패 무발송 | PASS |
| 4 | provider 접수 후 유실·저장 실패 (7.1) | 동 파일 "keeps the started fence when the provider accepts but result persistence fails"/"keeps an uncertain fence…", `sms-provider-acceptance.retry.spec.ts` "never retries the uncertain source" | PASS |
| 5 | 부분 발송 (7.1) | `sms-provider-acceptance.retry.spec.ts` "blocks partial batches…", "persists the partial fence and a restarted process still forbids every resend path" | PASS |
| 6 | 동시 수정·동시 claim·같은 멱등성 키 | `service-record-write-lock-races-lifecycle-client.e2e.spec.ts`(9.1에서 pin 갱신), `service-record-confirm-provider-races.e2e.spec.ts`, `message-delivery.controller.spec.ts` "converge duplicate manual requests with one idempotency key", re-entry dispatch 거절 테스트 | PASS |
| 7 | 서명된 계약 수정·iframe 종료·낡은 callback (5-4) | `contract-operation-guard.test.ts` "blocks an in-flight operation when its iframe closes…"/UNKNOWN·PARTIALLY_APPLIED 잠금, `new/page.behavior.test.tsx` "locks an iframe close without a validated callback", `eformsign-doc-dispatch-headless-envelope.spec.ts` | PASS |
| 8 | 다른 지점/권한 없는 요청 | `backend/test/e2e/multi-tenancy.spec.ts`, `backend/test/auth-e2e/tenant-isolation.spec.ts`(live-DB lane, carried), 요청 ID만 노출하는 문제 경계 스푸핑 테스트 | PASS (live lane carried) |
| 9 | 취소·인증 갱신·만료·네트워크 복구 (6d2) | `mobile/src/__tests__/middleware.test.ts` 만료 세션 조율·중첩 refresh 금지, `mobile/src/lib/api/__tests__/authenticated-fetch.test.ts` 1회 refresh 후 1회 재시도·abort 보존, `mobile/tests/phase3-integration.spec.ts` test 5 재시도 계측 | PASS |
| 10 | 구버전 클라이언트·웹훅·정상 빈 조회 | `problem-response.spec.ts` "keeps unconverted business rejections on their existing compatibility path", `problem-http.integration.spec.ts` statusCode/message/error 별칭 보존, `eformsign-webhook.controller.integration.spec.ts` 전체, `usePushNotification` 빈 결과=성공/실패 구분 테스트(FE 9.1 신규 포함) | PASS |
| 11 | Sentry 중복 capture 없음·요청 참조·민감정보 비노출 | `backend/infrastructure/observability/service-record-sentry.spec.ts` 15 tests(PII/token 제거, "captures … once", 5xx만 capture, 4xx drop) | PASS (코드·테스트 증거) / 실제 Sentry 수신 검증은 Phase 10 |

필수 시나리오에서 실제 갭은 2건뿐이었고 모두 이번 단위에서 시정했다: (a) FE 알림 조회 빈 성공 변환(위 결함 수정), (b) 퇴역 코드 pin e2e 갱신(아래).

### 6.1b 퇴역 코드 pin 갱신 (carried 해소)

`backend/test/e2e/service-record-write-lock-races-lifecycle-client.e2e.spec.ts` L429/478의 퇴역 코드 pin(`SERVICE_RECORD_FINALIZED`/`SERVICE_RECORD_START_DATE_LOCKED`)을 6.1b 매핑대로 `REQUEST_CONFLICT`로 갱신했다(production: `service-record-entry.service.ts` L270/L278, `service-record-lifecycle.service.ts` L492). 라이브 DB 게이팅 의미론은 변경하지 않았다. live-DB/e2e 레인 실행은 계획대로 carried이며 본 단위에서 실행하지 않았다.

### carried (9.1 이후)

- `BRANCH_CONTEXT_CHANGED`(로컬 전용 409 코드, message-delivery·branch-system-template 2곳)의 카탈로그 등록 또는 유지 확정 — 신규 카탈로그 코드이므로 gap-report·감사 후 결정. 소비자는 현재 상태 코드 기반 분기라 호환 영향 0.
- auth-e2e/e2e live-DB 레인(멀티테넌시 실DB, write-lock 시나리오 재실행)과 Phase 10 실환경 Sentry 수신 검증.

## 2026-09-22 배포·복구 절차 준비 (BJJ-319 phase 11.1)

`docs/error-management-rollout.md`를 추가했다: 배포 후보 고정(`06a8b68afbcea16314ade60bcd20b39f9976e59d` — 6.1 close + 7.1 + 8.1 + 9.1 + 10.1 doc-prep 통합), 단계별 감사 판정과 로컬 gate 결과, 「호환성 경계」의 어댑터·별칭 유지 하의 서버→클라이언트 배포 순서와 제거 gate, `retrySafety` durable fence를 해석하지 못하는 버전으로 되돌리지 않는 롤백 제약(위험 job 중단 후 안전 버전 복구), 운영 관측 항목(임계값·담당자 blank), BJJ-319 종료 조건 체크리스트. DB 마이그레이션 가정은 없다. 이 문서 작성은 dev 병합 승인이 아니며 대상 환경 배포 승인도 아니다. 위 호환성 경계의 어댑터 제거 조건은 그대로 유지된다.

## 2026-09-10 웹 직접 문자 후속 검증

웹 `sendSms`가 원본 오류를 보존하며, TemplateSendForm은 검증된 NOT_APPLIED와 UNKNOWN/PARTIALLY_APPLIED를 구분한다. 불확실한 요청의 동일 화면 재발송 차단, 확정 접수 수신자 제외, 새 입력 보존, 중복 확인/발송 중 방식 전환 격리와 commit 이후 상태 갱신을 적용했다. 제공기록지의 외부 API와 발송 정책은 기존 동작을 유지한다.

제품 SHA `8cc87adf33553f9cdb86e494391eb8da00a7b2db`: 관련29 tests/3 suites·타입·대상lint·UI gate 통과. fresh Sol correction SHIP/HIGH가 이전 지적을 모두 닫았다. 검토 순서/정확한 base/제한은 `docs/plans/bjj-319-remaining-plan.md`에 기록했다. 기존 unused-import 경고1개는 유지된다.

잠금 수명은 mounted 웹 SMS 화면이며 새로고침/재접속의 영속 멱등성을 대신하지 않는다. Task1.1은 추적 소스 3,111개/후보 797개의 의미 검토·분류와 테스트 매핑을 완료했고(미분류 0; migrated 45 / legacy 460 / no-direct-error-boundary 290 / approved-exception 2; 테스트 521/788 매핑), EM v1.0 규격 카탈로그(97 ID) 확보 후 797행 전수 매핑도 마감했다(2026-09-14; 761 mapped / 36 exempt). 이로써 Task1.1(목록·분류·테스트 매핑·규격 매핑)을 완료로 표시한다. 후보는 결함 수가 아니며 `docs/error-management-inventory.json`의 미확인 항목은 완료로 승격하지 않았다. dev 병합·배포·실제 발송은 하지 않았다.

## 2026-09-10 문자 사전 거절 8분기 전환

`resolveSmsRecipients`의 남은 원시 400 분기 8개(지점 컨텍스트 누락, client+employee 동시 지정, 빈/무효 수신자, client/employee 1건 규칙, client·employee 연락처 불일치, 무료 수신자 중복 일치)를 `REQUEST_INVALID` + `NOT_APPLIED`로 전환했다. 발송 전 거절이며 승인·로그 쓰기·공급자 호출 0회, 빈 params, 민감정보 비노출은 그대로다. 공유 카탈로그와 vendor는 변경하지 않았고 신규 공개 코드도 만들지 않았다.

통합 `f91fabdba`(base `5f87f8a3`, unit `5c6632133`): controller 46 + problem-response 8 = 54 tests, backend 타입·대상 lint·diff check 통과, red-first 11 failures 확인. read-only auditor FINAL SHIP/HIGH. 매핑·증거는 `docs/error-management-inventory.json`의 `sms-recipient-presend-legacy`(migrated)에 기록했다. 예약 일시 검증과 `ensureApproved` 승인 오류는 아직 레거시이며 Task 2.1 전체·Task 1.1·전체 이슈는 미완료다.
