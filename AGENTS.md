@~/.agents/playbook/AGENTS.md

## 백엔드 단위 테스트를 반복할 때

같은 spec을 여러 번 수정·검증할 때는 저장소 루트의 대화형 터미널에서 Jest를 한 번 띄운다.
아래 예시 경로는 실제 검증할 `backend/` 기준 경로로 바꾼다.

```sh
pnpm --filter ./backend test --runInBand --runTestsByPath domain/utils/holiday-review.spec.ts --watchAll
```

- 변경 후 새 실행의 파일명·테스트 수·결과를 확인한다. 자동 실행이 없으면 Enter로 다시 실행한다.
- Prisma 스키마·생성물, 의존성, 설정, 환경이 바뀌면 종료 후 다시 시작한다. 종료할 때는 `q`를 누르고 프로세스 종료를 확인한다.
- 대화형 입력이나 파일 감시가 불안정하면 `--watchAll`을 빼고 실행한다. 최종 검증은 감시를 종료하고 후보 커밋에서 기존 전체 테스트와 타입 검사를 새로 실행한다.

## Repo-local: UI 작업 규칙 (BabyJamJam Design System)

frontend/mobile의 UI를 만들거나 고치기 전에 **반드시** 다음 두 파일을 먼저 읽는다:

1. `docs/design-system/AGENT_UI_RULES.md` — 작업/보고 프로토콜과 금지 목록
2. `docs/design-system/component-manifest.json` — 사용 가능한 컴포넌트 전체 목록 (import 경로·대체 패턴 포함)

금지 요약 (ESLint `ui-architecture/*` rule + `lint:ui-architecture` baseline 게이트로 CI 강제):

- `page.tsx` 안에 local 컴포넌트를 정의하지 않는다 — 디자인 시스템 레이어로 추출 후 import.
- `INPUT_CLS` 같은 Tailwind 문자열 상수를 page에 두지 않는다.
- page에서 raw `<button>`/`<input>`/`<select>`/`<textarea>`/`<dialog>`를 쓰지 않는다.
- page의 className에는 layout 클래스만 — 시각 스타일(`bg-*`, `text-*`, `border-*`, `rounded-*`, `shadow-*`)은 컴포넌트 내부로.
- 필요한 컴포넌트가 없으면 page에 만들지 말고, 디자인 시스템에 추가를 먼저 제안한다.

## 로컬 패키지 lint를 반복할 때

같은 작업 트리에서 패키지 전체를 여러 번 검사할 때는 ESLint의 파일 내용 기반 캐시를 쓴다.
저장소 루트에서 아래 `./backend`를 검사 대상(`./frontend`, `./mobile` 포함)으로 바꾼다.

```sh
pnpm --filter ./backend run lint --cache --cache-strategy content --cache-location node_modules/.cache/agent-lint.eslintcache
```

첫 실행이 캐시를 만든다. 패키지별 로컬 캐시를 다른 작업 트리와 공유하지 않는다.
의존성·설정·플러그인·공유 규칙이나 파일 간 참조 관계가 바뀌면 해당 캐시를 폐기하고 기존 lint 명령을 쓴다.
최종 검증과 CI는 기존 캐시 없는 명령으로 실행하고 `lint:ui-architecture` 등 별도 검사도 그대로 수행한다.

## Repo-local: 인증이 필요한 로컬 QA

- 작업 worktree를 만든 직후 `env-bootstrap`을 실행한다.
- 브라우저 QA 서버는 desktop에서 `pnpm qa:fe`, mobile에서 `pnpm qa:mobile -- --port <port>`로 실행한다.
- 두 명령은 `frontend/.env.local`의 서버 전용 `LOCAL_AUTO_LOGIN_*` 값만 로컬 개발 프로세스에 전달한다. 값이 없거나 로컬 백엔드가 아닌 경우 서버 시작 전에 실패해야 한다.
- 자동 로그인 QA에 `next start`, 터널, reverse proxy, 비루프백 호스트를 사용하지 않는다. 배포와 production-mode 검증은 수동 로그인 경계를 유지한다.

## 로컬에서 타입 검사를 반복할 때

모바일 소스를 여러 번 수정할 때는 출력을 계속 읽고 종료할 수 있는 터미널에서 아래 명령을 저장소 루트 기준으로 한 번 실행한다. 프런트엔드는 `./mobile`을 `./frontend`로 바꾼다.

```sh
pnpm --filter ./mobile run type-check --watch --preserveWatchOutput --pretty false
```

- 최초 검사가 끝난 뒤 편집한다. 저장할 때마다 해당 변경의 새 검사 시작과 완료 메시지, 오류 수를 확인한다. 이전 출력으로 통과를 판단하지 않는다.
- 설정·의존성·생성 파일이 바뀌거나 변경 감지가 누락되면 종료하고 기존 단발 명령으로 다시 검사한다.
- 작업을 마치면 Ctrl+C로 종료하고 프로세스가 끝났는지 확인한다. 감시가 어렵거나 메모리가 부족하면 처음부터 단발 명령을 쓴다.
- 최종 검증은 감시를 종료한 뒤 후보 커밋에서 기존 타입 검사와 필수 검사를 새로 실행한다.

## Repo-local: QA DB와 테스트 계정

**머지 전 QA는 로컬 서버 + dev DB에서 한다.** 후보 worktree 루트에서 백엔드를 `pnpm dev:be`(포트 3001)로 먼저 띄우고, 이어서 위의 `pnpm qa:fe`(웹) 또는 `pnpm qa:mobile -- --port <port>`(모바일)를 띄운다. 두 QA 명령은 Next.js만 띄우고 백엔드는 띄우지 않는다. 백엔드는 `env-bootstrap`이 복사한 `backend/.env`의 dev Supabase(`ebiughoiebblasxwgxbe`)를 쓴다. Docker·Valkey·새 DB를 설치하거나 만들지 않는다. `docker-compose.auth-e2e.yml`은 auth e2e 테스트 전용이고 QA 환경이 아니다. dev DB에 마이그레이션·초기화·seed를 돌리지 않는다.

**dev DB 상태(2026-11-07):** 고객·제공인력은 아래 테스트 계정만 남기고 모두 삭제했다. 테스트가 아닌 고객·제공인력을 dev DB에 새로 넣지 않는다. prod DB(`dsaqfy…`, `backend/.env.prod`)는 실제 고객 데이터가 있는 운영 DB다.

**상시 QA 승인(운영자 결정, 2026-11-07):** "B" — 이 프로젝트의 모든 후보 커밋에 대해 `개발QA점` 범위 안의 테스트 데이터 쓰기를 커밋마다 다시 묻지 않고 허용한다(`~/.agents/playbook/domains/common/agents/qa.md` §2 Standing override). dispatch에는 이 문단을 `operatorOverride`로 인용한다.
- `isolationScope`: 지점 `개발QA점`(slug `dev-qa`). dev·prod 양쪽에 있다.
- `fixturePrefix`: `QA-`. QA가 새로 만드는 레코드 이름은 이 접두어로 시작하고, 만든 레코드는 전부 보고한다.
- `개발QA점` 밖의 레코드는 읽기·수정·메시지 발송을 하지 않는다. 벗어나면 멈추고 `POLICY`로 보고한다.

**테스트 계정 (dev·prod 공통, `개발QA점`):** 연락처는 개발자 본인 것이다. 알림·문자·이메일·전자서명 요청을 제한 없이 보내도 된다. 다른 실제 연락처는 입력하지 않는다. 연락처 값은 커밋하지 않고 git-ignored `frontend/.env.local`에만 둔다(키 목록: `frontend/env.local.tpl`). 값이 없으면 `env-bootstrap`을 먼저 실행한다. QA dispatch의 `--developer-contact-file`은 이 파일을 가리킨다.

| 역할 | 이름 | 전화 키 | 이메일 키 | dev id | prod id |
|---|---|---|---|---|---|
| 테스트 고객 | 테스트 고객 | `QA_DEVELOPER_PHONE` | `QA_DEVELOPER_EMAIL` | client 523 | client 189 |
| 테스트 제공인력 | 테스트 제공인력 (prod는 `QA-관리사`) | `QA_PROVIDER_PHONE` | `QA_PROVIDER_EMAIL` | employee 187 | employee 171 |

- 고객·제공인력 테이블에는 이메일 칸이 없다. 이메일은 이메일 수신이 필요한 흐름(예: 전자서명 수신자)에 입력할 때 쓴다.
- 새 테스트 고객·제공인력이 필요하면 위 연락처로 `개발QA점`에 `QA-` 접두어 이름으로 만든다. 지점별로 같은 전화번호는 한 번만 등록할 수 있다.
- 다른 지점에 같은 전화번호로 등록된 고객·제공인력 레코드는 개발자 본인의 실제 기록이다. QA에 쓰지 않는다.

## PR 검사 상태를 한 번에 조회할 때

여러 워크플로의 진행 상황만 볼 때는 저장소 루트에서 PR 단위로 조회한다. 예시의 `1159`를 대상 PR 번호로 바꾼다.

```sh
gh pr view 1159 --json headRefOid,statusCheckRollup
```

먼저 `headRefOid`가 확인 중인 후보 SHA와 같은지 대조한다. 다르면 해당 후보의 결과로 쓰지 않는다.
실패·누락·재실행, 단계별 로그나 아티팩트 확인에는 해당 실행을 `gh run view`로 직접 조회한다.
목록이 비었거나 일부만 보이면 미확인으로 둔다. 최종 판정에는 기존 필수 검사와 후보 SHA별 검증·감사 절차를 그대로 적용한다.

## 의존성 변경과 PR 검증을 병행할 때

아래 도구는 증거 수집용이다. 기존 승인 절차, 필수 검사, 독립 unit 리뷰, 정확한 후보 SHA에 대한 두 merge 감사와 환경별 merge 승인을 그대로 적용한다. 도구의 종료 코드나 보고서가 이 판정을 대신하지 않는다. 후보의 스크립트는 신뢰할 수 있는 버전에서만 실행하며, 신뢰하지 않는 PR 코드에 인증 정보를 제공하지 않는다.

1. **세션 시작과 인계** — 저장소에서 작업을 시작할 때 [watch](scripts/agent/watch.md)의 상태 조회로 기존 백그라운드 검사를 확인한다. `~/.local/state/bjj-agent-ci/`가 있으면 이 저장소의 각 SHA에 대해 `node scripts/agent/watch.mjs status MERGE_SHA`로 최신 시도를 확인한다. SHA를 생략하면 전체에서 가장 최근 한 건만 보인다. 실패, 취소, 누락, 오래된 상태 또는 조회 오류를 성공으로 취급하지 않는다. 같은 저장소의 미해결 결과는 해당 SHA와 실행 링크로 사용자에게 알린다. 무관한 작업의 merge 조건은 바꾸지 않는다.
2. **의존성 변경 전** — [deps](scripts/agent/deps.md)로 요청한 정확한 버전, 기존 소비자, 전이 의존성, 사용하지 않는 override와 upstream 보안 권고를 함께 확인한다. 누락된 근거는 별도로 확인한다. 저장소 루트의 Python 모듈 등 로컬 코드가 실행될 수 있으므로 신뢰한 checkout에서만 실행한다. 변경할 모든 핀과 이유를 한 번에 제시하고 필요한 승인을 받는다. 같은 manifest와 lockfile에서 함께 해결할 변경은 한 worker unit으로 묶고 독립 리뷰를 받는다. 승인되지 않은 추가 변경은 포함하지 않는다.
3. **CI가 실행되는 동안** — [packet](scripts/agent/packet.md)으로 unit 원장, 미검증·보류 항목, 공통 변경 경로, 검증 결과와 롤백 절차를 준비한다. CI 종료 후 같은 후보에서 최종 모드로 갱신하고 GitHub의 최신 필수 검사·워크플로·실행 결과와 대조한다. 오류나 불일치 시 원자료로 확인하고 누락된 증거를 보완한다. 현재 실행이 성공하고 출력 파일의 capture ID가 이번 실행의 성공 영수증과 일치할 때만 증거로 사용한다. 이전 스냅샷으로 통과를 판단하지 않는다. 감사 직전과 merge 직전에 PR head와 대상 브랜치를 다시 확인한다. 변경 시 기존 재검증·재감사 규칙을 적용한다.
4. **승인된 dev PR merge 후** — GitHub의 merged 상태·대상·merge SHA와 실제 포함된 변경을 확인한다. 기존 로컬 검증을 마친다. 변경 경로와 workflow의 push 조건을 보고 예상 workflow 전체를 명시해 dev에서 watch를 시작한다. 시작 영수증을 확인한 뒤 clean task worktree를 정리하고 merge 결과와 별도로 후속 CI의 진행 상태와 조회 방법을 바로 보고한다. 실행 실패 시 GitHub에서 직접 추적하며 감시 중이라고 말하지 않는다. 배포·프로덕션 승인, 명시적인 완료 대기 요청, 기존 동기 검증은 생략하지 않는다.
