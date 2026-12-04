# Desks 아키텍처

한국어 · [English](ARCHITECTURE.en.md)

Desks는 사용자 PC에서 실행돼요. Windows 앱과 브라우저는 같은 로컬 HTTP 서버를 사용하고, 서버는 공책과 실행 상태를 SQLite에 기록해요. AI 호출은 사용자가 로그인한 Codex와 Claude Code CLI가 맡아요. 설치와 테스트는 [개발 가이드](DEVELOPMENT.md), 공책 사용법은 [사용 가이드](USER-GUIDE.md)에 있어요.

- [전체 구성](#전체-구성)
- [프로세스와 시작 순서](#프로세스와-시작-순서)
- [모듈](#모듈)
- [데이터 모델](#데이터-모델)
- [실행 수명 주기](#실행-수명-주기)
- [CLI 연결](#cli-연결)
- [HTTP API](#http-api)
- [보안 경계](#보안-경계)

## 전체 구성

```mermaid
flowchart LR
  subgraph Windows["Windows 앱 (desktop/)"]
    Win["DeskWindow<br/>WinForms + 트레이"] --> View["WebView2"]
  end
  View -- "HTTP / SSE<br/>127.0.0.1:43817" --> Server
  Browser["브라우저 (npm run serve)"] -- HTTP / SSE --> Server
  subgraph Node["Node.js 서버"]
    Server["server.mjs<br/>라우팅 · 실행 펌프"] --> Store["store.mjs<br/>SQLite 트랜잭션"]
    Server --> CLI["cli.mjs<br/>CLI 탐색 · 프롬프트 · 실행"]
    Server --> Build["build-runner.mjs<br/>구현 합의"]
    Build --> CLI
    Server --> Inventory["extension-inventory.mjs<br/>설치 목록 조회"]
    CLI --> Turn["codex-turn.mjs<br/>Codex app-server"]
    CLI --> Snap["cli-snapshots.mjs<br/>Git 변경본"]
    CLI --> Att["attachments.mjs<br/>첨부 변환"]
    CLI --> Usage["weekly-usage.mjs<br/>주간 사용량"]
  end
  Store --> DB[("%LOCALAPPDATA%\Desks\desks.sqlite")]
  Build --> Objects[("desks.sqlite.builds<br/>파일 본문과 작업 사본")]
  CLI --> Codex["codex CLI"]
  CLI --> Claude["claude CLI"]
  Inventory --> Codex
  Inventory --> Claude
  CLI -- "일반 구현 · 프로젝트 리뷰" --> Folder[("프로젝트 폴더")]
  Build -- "제출 파일별 비교 · 적용" --> Folder
```

- **외부 npm 의존성이 없어요.** Node.js 내장 모듈(`node:sqlite`, `node:test` 등)만 사용하고, 화면의 Markdown 렌더러 `marked`는 `public/vendor/`에 포함돼 있어요.
- 화면(`public/`)은 빌드 단계 없는 ES 모듈이에요. 서버가 정해진 파일 목록만 정적으로 제공해요.
- 사용자가 로그인한 **로컬 CLI 프로세스**가 요청, 응답, 변경 파일 목록과 이번 차례의 첨부를 모델에 전달해요. 리뷰에서는 필요한 파일의 변경본을 따로 읽을 수 있어요.

## 프로세스와 시작 순서

`npm start`(`node server.mjs --desktop`) 기준이에요.

```mermaid
sequenceDiagram
  participant N as node server.mjs --desktop
  participant D as Desks.exe
  participant H as node server.mjs --native-host
  participant W as WebView2
  N->>N: desktop/ 소스가 빌드보다 새로우면 dotnet build
  N->>D: 실행 후 분리(detached)
  D->>D: 이름 있는 이벤트로 단일 인스턴스 확인
  D->>H: 서버 프로세스 시작 (stdin 연결 유지)
  H->>H: 기존 서버 /api/health 확인
  alt 이미 열린 Desks 서버
    H-->>D: SHARED http://127.0.0.1:43817
  else 새 서버
    H->>H: startDesks() · DB 잠금 · CLI 탐색 · 복구
    H-->>D: OWNED http://127.0.0.1:43817
  end
  D->>W: 주소로 이동
  Note over D,H: OWNED 서버는 앱 종료 시 stdin이 닫히면 실행 중인 작업과 함께 종료
```

| 실행 인자 | 동작 |
|---|---|
| `--desktop` | Windows 앱을 (필요하면 빌드 후) 띄우고 즉시 종료해요. |
| `--native-host` | 직접 시작한 서버는 `OWNED`와 주소를 출력하고 stdin이 닫히면 종료해요. 기존 서버를 찾으면 `SHARED`와 주소를 출력하고 호스트 프로세스만 종료해요. 기존 서버와 작업은 계속 실행돼요. |
| (없음) | 독립 서버(`npm run serve`)예요. Ctrl+C로 종료해요. |

두 번째 Windows 앱은 이름 있는 이벤트 `Local\Desks.ShowOffice`를 보내 기존 창을 열어요. 서버는 `desks.sqlite.owner`에 SQLite의 `BEGIN EXCLUSIVE` 잠금을 잡아 같은 공책 DB를 한 프로세스만 사용하도록 해요. 네이티브 호스트는 기존 서버의 `/api/health`가 반환한 앱 이름과 프로토콜 버전을 확인하고 호환되는 서버에 연결해요.

WebView2는 화면에 반영한 책상 상태를 Windows 창에 전달해요. 미니바는 이전 상태와 비교해 확인할 공책과 알림음을 결정하고, 사용자가 행이나 트레이 알림을 누르면 해당 책상 ID를 화면으로 돌려보내요. 미니바 표시·위치·항상 위와 소리 설정은 `%LOCALAPPDATA%\Desks\minibar.json`에 저장해요. [Windows 창](../desktop/Program.cs) · [미니바](../desktop/MiniBar.cs)

## 모듈

| 기능 | 코드 진입점 | 담당 범위 |
|---|---|---|
| 로컬 서버와 공책 | [server.mjs](../server.mjs) · [store.mjs](../store.mjs) | 서버의 `pump`가 실행 가능한 작업을 선택하고 `work`가 호출을 진행해요. `Store`가 예약, 상태 전이, 공책 기록을 트랜잭션에 묶어요. |
| CLI 연결 | [cli.mjs](../cli.mjs) · [codex-turn.mjs](../codex-turn.mjs) · [provider-catalog.mjs](../provider-catalog.mjs) | CLI 탐색, 일반 공책 프롬프트, 출력 해석, 세션 복원을 담당해요. Codex 실행 중 추가 지시·중단은 app-server JSON-RPC로 전달해요. |
| 첨부와 리뷰 자료 | [attachments.mjs](../attachments.mjs) · [cli-snapshots.mjs](../cli-snapshots.mjs) | 첨부의 형식을 검사해 각 CLI 입력으로 변환하고, 일반 구현·프로젝트 리뷰에서 실행 시점의 Git 변경본을 수집해요. |
| 방향 비교와 설계 합의 | [store.mjs](../store.mjs) · [consensus.mjs](../consensus.mjs) · [consensus-view.js](../public/consensus-view.js) | 단계 예약과 저장, 합의 응답·쟁점 판정, 좌석 상태 표시를 나누어 담당해요. |
| 구현 합의 | [build-state.mjs](../build-state.mjs) · [build-runner.mjs](../build-runner.mjs) · [build-output.mjs](../build-output.mjs) | 단위 계획부터 검토까지의 상태 전이, 제출 판본·검증 근거 수집, 단계별 응답 형식을 정의해요. |
| 작업 사본과 원본 적용 | [build-files.mjs](../build-files.mjs) · [build-tools.mjs](../build-tools.mjs) · [build-sandbox.mjs](../build-sandbox.mjs) · [build-boundary.cs](../build-boundary.cs) · [build-apply.ps1](../build-apply.ps1) | 파일을 해시별로 보관하고 단계별 도구를 제공해요. 원본 쓰기 제한을 점검하고 검증 사본에서 명령을 실행해요. 원본 적용기는 파일별로 이전 바이트를 대조해요. |
| 쓰기 프로세스 수명 | [process-guard.mjs](../process-guard.mjs) · [process-guard.ps1](../process-guard.ps1) | Windows에서 구현 작업이 시작한 프로세스와 그 자식을 작업 개체(Job Object)에 묶고 종료 여부를 확인해요. |
| 사용량과 설치 목록 | [weekly-usage.mjs](../weekly-usage.mjs) · [extension-inventory.mjs](../extension-inventory.mjs) · [extensions.js](../public/extensions.js) | CLI 주간 사용량을 읽고 사용자·프로젝트 환경에서 확인한 스킬과 플러그인을 필요 목록과 대조해요. |
| 웹 화면 | [app.js](../public/app.js) · [response.js](../public/response.js) · [document-preview.mjs](../document-preview.mjs) · [seat-motion.js](../public/seat-motion.js) | 공책 입력과 상태 갱신, 답변 렌더링, 서버에서 제공하는 프로젝트 Markdown 미리보기, 좌석 동작을 담당해요. |
| Windows 화면 | [Program.cs](../desktop/Program.cs) · [DeskTray.cs](../desktop/DeskTray.cs) · [MiniBar.cs](../desktop/MiniBar.cs) · [DeskSounds.cs](../desktop/DeskSounds.cs) | WebView2 창과 로컬 서버의 수명, 트레이, 작업 미니바, 상태별 알림음을 관리해요. |

## 데이터 모델

표시 언어는 `desksSettings.language`에 공통으로 저장해요. 앱은 저장값이 없을 때 Windows 표시 언어로 초기화하고, 각 창은 상태 갱신 시 같은 저장값을 사용해요. 지원 언어 목록은 [languages.js](../public/languages.js)에 있어요. 언어를 추가하려면 목록에 코드를 등록하고 [웹 화면](../public/locales), [서버 문구](../locales), [Windows 리소스](../desktop/Labels.resx)에 번역을 추가해요. 공책 원문과 사용자 입력은 번역 사전에 넣지 않아요.

공책과 실행 상태는 SQLite에 저장해요(WAL 모드, 외래 키 사용). 시작할 때 `PRAGMA user_version`과 실제 스키마를 확인해 필요한 이관을 적용해요. 구현 합의에서 보관한 파일 본문은 DB 옆 `desks.sqlite.builds/objects`에서 해시로 읽어요. 백업·복원할 때는 서버를 종료하고 DB와 `desks.sqlite.builds` 폴더 전체를 함께 복사해요. [저장 위치와 복구](USER-GUIDE.md#저장-위치와-복구)

```mermaid
erDiagram
  projects ||--o{ tasks : "하위 작업"
  projects ||--o{ decisions : "버전별 결정"
  projects ||--o{ runs : "프로젝트 실행"
  tasks ||--o{ attachments : "첨부 원본"
  runs ||--o{ entries : "실행 기록"
  runs ||--o| questions : "결정 요청"
  runs ||--o{ supplements : "추가 지시"
  runs ||--o| jointDesigns : "방향 비교 또는 설계 합의"
  jointDesigns ||--o{ designSteps : "좌석별 단계"
  runs ||--o| buildRuns : "구현 합의"
  buildRuns ||--o{ buildRecords : "단위 계획과 판본별 검증"
  buildRecords ||--o| buildReceipts : "응답 접수"
  entries ||--o| entryArtifacts : "전체 변경본"
  requiredExtensions ||--o{ extensionChecks : "환경별 확인 기록"
  projects ||--o{ seats : "deskId"
  tasks ||--o{ seats : "deskId"
```

> 프로젝트 책상과 작업 책상은 모두 **책상(desk)** 이에요. `deskId`는 프로젝트 ID 또는 작업 ID이고, 프로젝트 책상의 `deskId`는 `projectId`와 같아요.

| 테이블 | 핵심 열 | 설명 |
|---|---|---|
| `projects` | `folder`, `folderKey`(UNIQUE), `goal`, `referenceFolders`, `claudeCommands` | 주 작업 폴더는 한 번만 등록돼요. 선택한 참고 폴더의 이름과 실제 경로는 프로젝트별로 저장해요. `claudeCommands`는 새 구현 합의에서 Claude 검토 명령을 미리 허용할지 정해요(기본 꺼짐). |
| `repositories` | `alias`(NOCASE), `folder`, `type`, `status`, `gitDir`, `commonDir`, `identity` | 저장소 탭에 등록한 worktree·별도 체크아웃. `pending`→`active`→`removed`로 바뀌고, 등록 시 Git 경로와 폴더 식별값을 저장해 교체를 감지해요. |
| `tasks` | `owner`, `done`, `revision`, `repositoryId` | 작업 책상. `owner`는 공책을 가진 좌석, `revision`은 낙관적 동시성 검사용이에요. `repositoryId`가 없으면 기본 폴더에서 작업해요. |
| `seats` | PK(`deskId`,`provider`), `model`, `effort`, `sessionId`, `cursor`, `decisionVersion` | 책상×AI 조합의 설정과 CLI 세션. `cursor`는 이 좌석이 마지막으로 전달받은 공책 위치예요. |
| `runs` | `purpose`, `status`, `requestId`(UNIQUE), `folder`, `throughSeq`, `decisionVersion`, `pid` | 공책에서 맡긴 실행 한 건. 협업 모드에서는 한 실행 아래 여러 CLI 호출이 있어요. `folder`는 실행을 만들 때의 작업 폴더이고, 구현 대기는 이 경로가 겹치는지로 판단해요. |
| `jointDesigns` · `designSteps` | `runId`, `baseline`, `round` · `stage`, `provider`, `targetId`, `attempt` | 방향 비교·설계 합의의 시작 조건과 회차, 각 단계의 담당자·대상 판본·응답·재시도를 보관해요. |
| `entries` | `seq`, `kind`, `author`, `runId` | 공책 기록. `kind`: `goal` `request` `answer` `supplement` `activity` `move` `result` `question` `error` |
| `entryArtifacts` | `body` | 변경본 전체 JSON. `entries.artifacts`에는 파일 경로 요약만 둬요. |
| `buildRuns` | `runId`, `state` | 구현 합의의 현재 단위, 판본, 검증 입력, 담당자, 사용자 응답 대기 상태, 완료 후 보고할 `followUps`(가정·보류·미합의·직접 확인) |
| `buildRecords` | `id`, `runId`, `kind`, `body` | 계획·제출·확인 이력. 판본의 파일 정보가 보관 폴더의 본문 해시를 참조해요. |
| `buildReceipts` | `attempt`, `fingerprint`, `recordId` | 시도별 응답을 식별해 이미 처리한 응답의 중복 반영을 막아요. |
| `attachments` | `bytes`(BLOB), `entryId`, `position` | 업로드 파일 원본. `entryId`가 없으면 아직 보내지 않은 첨부예요. |
| `supplements` | `mode`, `status`, `nextRunId` | 실행 중·대기 중 추가 지시 |
| `questions` | `status`, `options`, `nextRunId` | AI의 결정 요청. 책상당 열린 질문은 하나예요. |
| `decisions` | PK(`projectId`,`version`), `withdrawn` | 프로젝트 결정의 버전 이력(추가·수정·철회) |
| `requiredExtensions` | `id`, UNIQUE(`provider`, `kind`, `identifier`), `name`, `source` | 모든 책상에서 공유하는 필요 목록이에요. |
| `extensionChecks` | PK(`itemId`, `scope`), `status`, `checkedAt` | 사용자 환경(빈 문자열) 또는 프로젝트 ID별 마지막 확인 결과예요. 등록을 제거하면 함께 삭제돼요. |
| `extensionInventories` | PK(`scope`), `inventory`, `checkedAt` | 환경별 마지막 조회 시각과 AI·종류별 설치 목록을 저장해요. 불완전한 조회는 이전 목록과 그 시각을 보존해요. |

등록 후 첫 조회까지는 **미확인**이에요. CLI가 해당 환경에서 식별자를 반환하면 **설치됨**, 완전한 목록에 없으면 **설치 필요**, 불완전한 목록에 없으면 **확인 불가**로 표시해요. Claude 플러그인의 `project`·`local` 항목은 등록된 프로젝트 경로와 대조하고, 범위를 해석할 수 없는 항목이 있으면 목록을 불완전한 것으로 취급해요.

### 무결성 규칙(부분 고유 인덱스)

| 인덱스 | 보장 |
|---|---|
| `active_desk` | 한 책상에서 `queued`/`running`/`uncertain` 실행은 하나뿐 |
| `active_folder_writer` | 작업 폴더마다 `running` 또는 `uncertain`인 일반 구현은 하나뿐. 스케줄러가 상하위 폴더 간 충돌도 확인해요. |
| `open_question` | 한 책상에서 열린 질문은 하나뿐 |
| `runs.requestId` UNIQUE | 같은 요청 ID 재전송은 기존 실행을 돌려줌(중복 클릭·재시도 안전) |

조회용 부분 인덱스 `entries_latest`(`deskId`,`seq` · 활동 제외)는 `/api/state`가 다른 책상의 최신 기록을 찾을 때 활동 행을 읽지 않게 해요. 기존 DB에는 시작할 때 추가돼요.

## 실행 수명 주기

공책을 옮기면 담당 좌석과 리비전이 바뀌어요. AI 호출은 지시를 보내거나 협업 모드를 시작할 때 예약해요. 일반 작업은 실행 한 건의 상태를, 협업 모드는 상위 실행과 각 단계의 상태를 함께 기록해요.

| 요청 | 실행 종류 | 처리 단위 | 완료 결과 |
|---|---|---|---|
| 대화·설계, 공책 리뷰, 프로젝트 리뷰, 구현 | `chat`, `review`, `projectReview`, `implement` | 한 좌석의 공책 작업 | 답변, 설계안, 변경본 또는 사용자 결정 요청 |
| 방향 비교 | `jointDesign` | 두 원안 → 교차 리뷰 → 종합 | 선택할 방향을 담은 비교 결과 |
| 설계 합의 | `consensus` | 두 원안 → 판본 → 상대 응답 | 채택 판본 또는 미합의 보고서 |
| 구현 합의 | `agreedBuild` | 단위 계획 → 기준 검토 → 구현·검토 | 단위별 제출 판본과 인수 근거 또는 미합의 기록 |

단독 작업에서 설명·계획·설계안 작성은 모두 `chat`으로 분류해요. 기존 공책에 저장된 `design`은 설계로 표시해요. 방향 비교와 설계 합의에서는 각 단계의 역할에 따라 설계나 리뷰를 수행해요.

아래 상태도는 일반 작업에 적용돼요.

```mermaid
stateDiagram-v2
  [*] --> queued: submit / answer / 후속 예약
  queued --> running: claim()
  queued --> cancelled: cancel
  running --> completed: 결과
  running --> question: status=decision
  running --> failed: 오류 / 비쓰기 실행 중 앱 종료
  running --> cancelled: 정지
  running --> uncertain: 구현 중 앱 종료
  uncertain --> cancelled: resolve (사용자 확인)
  question --> [*]: answer → 새 실행
```

1. **예약** — `Store.submit`이 공책 담당자·리비전·열린 질문·보류 지시를 검사하고 `queued` 실행과 `request` 기록을 한 트랜잭션에 만들어요.
2. **선택** — `pump()`가 일반 작업(`claim`), 구현 합의(`claimBuild`), 설계 단계(`claimDesign`)에서 실행 가능한 항목을 가져와요. 일반 구현은 같은 폴더나 상하위 폴더의 구현·프로젝트 리뷰와 차례를 조정해요. 선택 시 좌석의 세션·`cursor`와 현재 공책 끝(`throughSeq`)·결정 버전을 실행에 고정해요.
3. **실행** — `work()`가 이번에 전달할 요청의 첨부를 모으고(합계 32 MiB 이하) `executeRun()`을 호출해요. CLI가 보고한 활동은 최대 4,000자로 잘라 `activity`에 저장하고 SSE로 변경을 알려요. 민감값 처리 범위는 [보안 경계](#보안-경계)에 정리했어요.
4. **종료** — `Store.finish()`가 결과/질문/오류 기록, 좌석 `cursor`·세션 갱신, 대기 중 추가 지시의 후속 예약을 한 트랜잭션으로 처리해요.
5. **복구** — `Store.recover()`는 실행 중이던 일반 구현을 `uncertain`에 두고, 사용자가 기존 프로세스의 종료와 파일 상태를 확인할 때까지 쓰기 차례를 유지해요. 일반 읽기 작업은 `failed`가 돼요. 방향 비교·설계 합의는 진행 중이던 개별 단계가 실패 상태가 돼요. 구현 합의는 결과를 받지 못한 시도를 `blocked`에 두고 부분 적용이나 종료 여부를 확인해야 하면 폴더 점유를 유지해요.

### 방향 비교

작업 공책의 방향 비교는 상위 실행 한 건이 책상을 점유해요. `jointDesigns`에 시작 시점의 목표와 좌석 설정을, `designSteps`에 회차별 설계·리뷰·종합 결과와 질문을 저장해요. `startDesign`으로 시작하고, `GET /api/designStep?id=`로 원문을 열고, `resumeDesign`으로 질문에 답하거나 실패한 단계만 다시 실행해요. 단계 CLI는 새 세션을 사용하고 일반 좌석 커서는 그대로 유지해요. 단계에 전달하는 `joint.mode`가 `joint`이면 방향 비교 지시를, `consensus`이면 설계안 지시를 사용해요.

### 설계 합의

설계 합의(`purpose='consensus'`)도 상위 실행 한 건이 책상을 점유하고 `startDesign`(`mode:'consensus'`, 응답 턴 상한 2·4·6), `resumeDesign`, `designSteps`를 함께 써요. 단계는 `draft` 두 개 → `version`(v1) → `response`(turn 1부터)예요. 응답은 이전 판본을 대상으로 하고, `verdict='revise'`이면 수정한 판본을 남겨요. 판본을 작성한 좌석의 상대가 `agree`를 제출하면 합의가 성립해요.

쟁점 규칙과 응답 스키마는 `consensus.mjs`에, 원장·턴 상한·종료 결과는 `jointDesigns`의 `ledger`·`maxTurns`·`outcome`(`agreed`/`userDecided`/`unresolved`)에 있어요. 두 좌석이 연속한 턴에서 새 근거 없이 `keep`하면 서버가 그 쟁점을 사용자에게 넘겨요. 질문은 다음 응답 단계(동의하면서 넘겼다면 그 단계)에 쟁점 ID와 함께 저장되고, `resumeDesign`의 `answers`(`{쟁점 ID: 답변}`)로 답해요. 응답 저장, 원장 병합, 다음 단계 생성은 한 트랜잭션이에요. 상태 API에는 원장 요약만 있고 전체는 `GET /api/ledger?runId=`로 읽어요. 화면 문구는 `public/consensus-view.js`의 순수 함수가 정해요.

첫 판본과 응답 단계의 일반 질문에 답하면 그 답도 현재 회차의 원장에 사용자 결정으로 남아요. 응답 도중 답변을 받은 좌석은 같은 턴에서 `revise`로 새 판본을 써야 하고, 상대 좌석이 그 판본에 동의해야 완료돼요. 이 규칙은 CLI 출력 스키마와 저장소 양쪽에서 검사해요.

### 구현 합의

채택된 설계 카드나 입력창에서 `POST /api/startBuild`를 호출하면 서버가 공책의 담당자·리비전·열린 질문을 확인해요. 작성자가 단위와 인수 기준을 제안하고 상대가 동의하면 구현을 시작해요. **계획 먼저 보기**를 골랐다면 사용자가 시작할 때까지 기다려요.

1. **작업 사본**을 만들 때 Git이 추적하는 파일과 무시되지 않은 미추적 파일을 조사해요. 지원하는 파일의 본문을 해시로 보관하고 이를 복원해 별도 작업 사본을 만들어요. 구현자는 단계에 허용된 Desks 도구로 이 사본을 수정해요.
2. **원본 적용** 전에 서버가 변경 대상, 이전·이후 파일 정보와 적용 권한을 기록해요. 적용기는 파일마다 허가와 이전 바이트를 확인해요. 외부 편집, 추가 지시, 프로젝트 결정 변경으로 적용을 멈추면 원본과 보관한 제안을 대조할 수 있어요. 제출 파일의 외부 편집은 단위당 두 번까지 작업본에 자동으로 반영하고, 검증 기준이 이름으로 지목하지 않은 파일의 변경은 검증 입력만 새로 보관해 다시 검토해요. 사용자가 고친 줄을 없애는 병합은 묻지 않고 적용하지 않아요. 원본의 사용자 편집을 작업본에 되돌리고 AI의 제안은 기록으로 남겨 `followUps`에 올려요.
3. **검토**는 제출 판본, 검증 입력, 합의한 기준 버전에 묶여요. `inspect`는 고정 파일의 지정 위치를 읽고, `command`는 새 격리 사본에서 등록한 명령을 실행해요. `userCheck`는 사용자가 선택한 통과·실패와 실제 관찰을 저장해요. 같은 판본·입력·기준에서는 최신 결과를 사용하고, 실패로 기록된 필수 기준이 있으면 승인할 수 없어요. 기록이 없는 `userCheck` 기준은 승인 조건에서 빼고 `followUps`에 직접 확인 항목으로 남겨요. 판정 선택을 받기 전에 저장한 기록은 통과로 보지 않아요.
4. **승인**하면 근거와 단위별 제출 판본을 남기고 다음 단위로 진행해요. 계획을 두 번 반대하면 최신 계획으로, 제출 판본이 세 번째 검토에도 지적이 남으면 그 단위를 `held`(미합의 진행)로 기록하고 다음으로 넘어가요. 어느 경우든 반대 이유와 남은 지적은 `followUps`에 `unresolved`로 남고, 공책 담당 AI가 어느 쪽인지에 따라 문구가 달라요. 이미 미합의로 멈춘 예전 실행에는 사용자 인수·재개 동작이 남아 있어요.

AI는 구현 합의에서 사용자에게 묻지 않고 되돌리기 쉬운 선택으로 진행해요. 응답 페이로드의 `assumptions`는 `followUps`에 `assumption`으로 쌓이고 이후 호출에 고정해 전달해요. 그래도 질문하면 서버가 한 번 스스로 정하라고 되돌린 뒤에야 사용자에게 보내요. 계획의 `dependsOn`은 앞 단위 번호를 가리키고, 미합의로 넘어간 단위에 의존하는 단위는 시작 없이 `held`(`skipped`)로 기록해요. 검토 지적의 `cause: external`은 검토 스냅샷의 작업 밖 변경 파일(`outsideChanges`)을 가리킬 때만 인정해요. 종료된 실행의 카드와 결과 글, 합의 요약은 `followUps`를 그대로 보여 줘요. 사용자는 항목마다 확정(`buildAction`의 `confirmFollowUps`, 항목에 `confirmed` 기록)하거나, 고른 항목을 지시로 하는 새 `startBuild`로 이어가요. 묻지 않고 반영한 외부 변경 파일은 `absorbed`로 모아 카드에 개수로 보여 줘요. `projects.claudeCommands`가 켜진 프로젝트의 새 구현 합의는 Claude 검토 명령을 허용한 상태로 시작하고, 요청에 명시한 값이 우선해요.

진행 중인 지시와 사용자 선택은 `POST /api/buildAction`이 받아요. 판본·검증·병합 기록은 `GET /api/buildDetail`로 열어요. 저장한 판본끼리의 비교와 현재 원본과의 비교를 구분해 제공해요. [상태 전이와 검증 테스트](../test/build.test.mjs)

### 추가 지시(supplement)

| `mode` | 언제 | 흐름 |
|---|---|---|
| `append` | 실행이 아직 `queued` | `attached` — 첫 프롬프트에 합쳐져요. |
| `steer` | Codex 실행 중 | `sending` → `delivered` / `unconfirmed` — app-server `turn/steer`로 현재 차례에 전달 |
| `next` | 실시간 입력이 없는 연결 | `pending` → 성공 시 `scheduled`(후속 실행), 실패·질문·중단 시 `held` |
| `replace` | 멈추고 이 지시로 계속 | `pending` → 실행 중단 후 같은 좌석에 새 실행 예약 |

`held` 상태 지시가 남아 있으면 공책 이동·작업 완료 전에 사용자가 확인(철회)해야 해요.

### 프롬프트 구성(`notebookPrompt`)

새 대화는 `auto`로 접수해요. 임시 폴더의 독립된 CLI가 현재 메시지와 최근 대화를 읽고 종류를 정하면 같은 실행을 기존 대기열에 다시 넣어요. Codex는 모델 목록에 있는 6.1 Terra를 우선 사용하고, Claude는 Haiku로 분류해요. 실제 작업에는 좌석에서 지정한 모델과 추론 강도가 적용돼요. 공책에서 직접 맡긴 리뷰·구현과 열린 질문에 대한 답변은 종류가 정해져 있어 바로 이어가요.

일반 질문에 답할 때 `answer.purpose`를 생략하면 이전 차례의 역할을 이어가요. 값을 보내면 `chat` 또는 `implement`로 다음 차례를 만들어요. `review`와 `projectReview`는 `independentReview: true`로 요청할 수 있어요. 독립 리뷰는 새 세션을 열고, 공책 원안·요구사항·첨부·저장된 변경본 중 대상에 연결된 자료를 골라 전달해요. 이 실행의 세션과 커서는 일반 좌석에 덮어쓰지 않아요.

세션을 재개할 때는 좌석이 이미 본 기록을 다시 보내지 않아요.

- 역할 지시(작업 종류별 설명), 프로젝트 폴더, 응답 형식(`completed`/`decision`) 규칙
- 처음 전달하거나 내용이 달라진 프로젝트·작업 이름과 목표
- 프로젝트의 현재 참고 폴더 이름·경로 목록. 같은 세션에서는 목록이 달라졌을 때 한 번 갱신하고, AI가 요청하면 해당 실행의 읽기 전용 도구로 파일 목록·검색 결과·본문을 조회해요.
- 새로 바뀐 프로젝트 결정(좌석이 본 버전 이후)
- 새 세션에서 복원할 원래 지시와 이후 대화
- 프로젝트 책상에서는 새로 생기거나 내용이 달라진 하위 작업 현황
- 재개 시 좌석 `cursor` 이후의 요청·응답과 변경 파일 경로. 같은 세션이 작성한 응답은 새로 수집된 경로만 전달해요.
- 공책 리뷰에서는 참조한 결과들의 고정 변경본을, 프로젝트 리뷰에서는 시작 시점의 Git 변경본을 파일별로 조회할 수 있는 임시 목록 경로. 일반 구현은 실행 직전 작업 폴더를 기준으로 바뀐 줄과 앞뒤 세 줄을 unified diff(`.diff`)로 저장해요. 파일 끝 줄바꿈이 없는 줄에는 Git처럼 `\ No newline at end of file`을 붙여요. 한 결과에 최대 1,000개 경로를 남기고 프롬프트에는 그중 처음 100개까지만 나열해요. 본문을 생략한 파일 수와 목록 밖의 경로 수는 구분해요. CLI 종료 시 임시 자료를 정리해요.
- 이번 사용자 지시와 추가 지시

긴 항목은 앞뒤를 남기고 가운데를 생략(`shorten`)해 크기를 제한해요.

## CLI 연결

| | Codex | Claude Code |
|---|---|---|
| 탐색 | PATH, `%APPDATA%\npm`, Codex 데스크톱 앱 패키지, `~/.local/bin`, WinGet 링크 | PATH, `~/.local/bin`, WinGet 링크·패키지 |
| 실행 | `codex app-server` JSON-RPC(`thread/start`·`thread/resume` → `turn/start`, 실행 중 `turn/steer`·`turn/interrupt`). 일반 공책 작업은 app-server 초기 연결이 호환되지 않으면 `codex exec --json`으로 재시도하며, 구현 합의에는 app-server가 필요해요. | `claude -p --output-format stream-json --include-partial-messages`. 일반 공책의 단독 실행은 `--input-format stream-json --replay-user-messages`로 입력을 열어 두고 추가 지시를 받아요. |
| 구조화 응답 | `--output-schema` / app-server `outputSchema` | `--json-schema` |
| 대화·설계와 리뷰 | ‘나 대신 승인’. 작업 지시에서 파일 수정 제외 | `--tools Read,Glob,Grep,Bash,Skill,WebSearch,WebFetch,Agent --permission-mode auto` (편집 도구는 제외. 셸로 파일을 바꾸지 않는 제한은 작업 지시에 담고, 하위 에이전트도 같은 도구 범위 안에서 실행) |
| 구현 | ‘나 대신 승인’. 프로젝트 파일 수정과 검증 | `Edit,Write` 추가, `--permission-mode auto` |
| 구현 합의 | 단계별 Desks 도구 | `Read,Glob,Grep,Skill`과 단계별 Desks 도구. 웹 도구·하위 에이전트 제외 |
| 확장과 도구 | 일반 공책은 Codex의 플러그인·내장 웹 검색 설정을 사용하고 하위 에이전트를 허용. hooks·앱 연결·컴퓨터 및 브라우저 조작은 비활성 | `--strict-mcp-config`. hooks는 작업 분류·합의 리뷰·외부 요청 분석·구현 합의에서만 비활성이고 그 밖의 실행은 사용자 설정을 따름. 작업 분류와 격리 리뷰에서는 슬래시 명령도 비활성 |
| 세션 재개 | `thread/resume` (대체 경로: `exec resume <id>`) | `--resume <id>` |
| 첨부 | 이미지는 `--image` 또는 입력 블록, PDF는 `pdftotext`로 텍스트화(같은 내용은 서버 실행 중 최근 32개까지 재사용하고, 동시에 들어온 같은 PDF는 추출 한 번을 함께 기다려요) | 이미지·PDF를 base64 블록으로 원본 전달 |
| 주간 사용량 | app-server `account/rateLimits/read` (모델 호출 없음) | `claude -p /usage` 출력 파싱 |
| 호출별 토큰 | 부모 스레드가 보고한 수치를 표시해요. 재개 시 이전 누계가 필요해요. | 새 세션은 하위 에이전트까지 포함한 최신 모델별 누계를 사용해요. 재개한 호출은 중복을 제거한 결과별 모델 증분을 합산하고, 호출분을 구할 수 없으면 미확인으로 남겨요. |

일반 공책 작업에서 Codex는 새 세션과 재개 세션 모두 `workspace-write`, `approvalPolicy=on-request`, `approvalsReviewer=auto_review`로 실행해요. 승인이 필요한 요청은 Codex가 심사해 허용하거나 거절해요. 작업 종류 자동 분류와 대체 실행도 `codex exec --approve-for-me`를 사용해요. 자동 분류는 별도 임시 폴더에서 셸 도구를 끈 채 실행해요. 구현 합의의 Codex 세션은 `read-only`와 `approvalPolicy=never`를 사용하고, 단계에 허용된 Desks 도구를 통해 작업본을 편집하거나 검증해요.

세션을 찾을 수 없거나 모델과 호환되지 않으면 공책에서 문맥을 복원해 새 세션으로 한 번 다시 실행해요. 구현 합의의 검토를 재개할 때는 새로 기록된 사용자 관찰을, 새 세션으로 복원할 때는 해당 판본·입력의 기준별 최신 관찰을 전달해요. Windows에서 쓰기 작업에 속한 CLI는 작업 개체와 종료 요청 파일로 수명을 관리해요. 그 밖의 일반 자식 프로세스는 중단 시 `taskkill /t /f`로 정리해요.

#### 데스크톱 Codex와 달라지는 실행 설정

데스크톱과 CLI는 기본 설정 파일을 공유해요. Desks는 아래 값을 실행 인자, 스레드 또는 차례 설정으로 전달해요. [Codex 설정 문서](https://learn.chatgpt.com/docs/config-file/config-basic) · [공책 실행](../codex-turn.mjs) · [CLI 실행](../cli.mjs)

| 적용 경로 | Desks의 설정과 영향 |
|---|---|
| 일반 공책 및 대체 실행 | 기본 app-server와 대체 exec 모두 Codex의 웹 검색 설정을 따라요. 검색 완료 이벤트의 검색어·페이지 열기·페이지 내 찾기를 상세 활동에 저장해요. 하위 에이전트는 일반 공책에서 허용하고 자동 분류·합의 요약·구현 합의에서 꺼요. hooks·앱·컴퓨터 및 브라우저 조작에는 비활성 옵션을 전달해요. |
| 하위 에이전트 | V1은 app-server의 `spawnAgent`와 exec의 `spawn_agent` 호출 시도를 ID별로 한 번 세요. 상세 활동에는 확인된 시작·실패·중단을 표시하고, 결과가 없으면 실행을 마칠 때 `하위 에이전트 결과 미확인`을 남겨요. V2는 생성 후 받은 `subAgentActivity`의 `started`로 집계하고 에이전트 경로를 표시해요. Codex 0.170.0의 `exec --json`에는 V2 생성 이벤트가 빠지므로, 대체 실행의 스킬 목록에 일부 호출의 기록 누락 가능성을 표시해요. 기록에는 V1·V2 구분이 없어서 스킬 목록은 두 기준을 함께 안내해요. |
| MCP | 일반 작업에서는 등록한 참고 폴더가 있으면 Desks의 조회 도구를 연결해요. 구현 합의는 단계별 `desks` 서버에 같은 조회 도구를 추가해요. Windows에서 일반 작업 설정과 구현 합의 설정을 각각 조회했을 때 사용자 MCP도 목록에 남았어요. 구현 합의 설정의 임시 스레드에서는 `mcpServerStatus/list`로 Desks 외의 서버가 제공하는 도구도 확인했어요. Desks는 판본에 연결된 자체 검증 기록을 승인 근거로 사용해요. |
| 승인과 작업 폴더 | 일반 공책은 프로젝트 폴더에서 ‘나 대신 승인’을 쓰고 Windows 샌드박스에 `elevated`를 지정해요. 일반 대화·리뷰의 수정 제한은 역할 지시에 담겨 있어요. 구현 합의는 별도 좌석 폴더에서 셸을 끄고 읽기 전용으로 실행하며, 편집과 검증용 Desks 도구는 단계마다 달라요. 프로젝트 로컬 스킬의 탐색 기준 폴더도 달라질 수 있어요. |
| 설정 파일과 보조 호출 | 일반 공책은 사용자 설정을 읽어요. 자동 분류·합의 요약은 `--ignore-user-config`와 `--ephemeral`로 별도 임시 폴더에서 실행하고 셸과 웹 검색을 꺼요. 요약은 읽기 전용이에요. 구현 합의의 app-server에도 `web_search="disabled"`를 전달해요. |
| 모델·문맥·화면 | 좌석에서 지정한 모델·추론 강도와 Fast의 우선 처리 요청을 차례에 전달해요. 자동 분류는 가능한 경우 Terra low, 합의 요약은 전역 설정(기본 Terra high)을 사용해요. 공책의 역할·결정·이전 차례와 답변 스키마를 함께 전달해요. 데스크톱의 대화 화면을 그대로 재현하지 않으며, app-server가 보내는 클라이언트 요청에는 미지원 응답을 반환해요. |
| 실행 파일과 조회 전용 명령 | Windows에서 Desks는 사용자 npm 설치를 먼저 찾기 때문에 데스크톱 번들 CLI와 버전이 달라질 수 있어요. 독립 CLI 사용 시 데스크톱 전용 실행기 환경 변수도 해제해요. `--disable remote_plugin`은 설치된 플러그인 목록 조회에만 사용해요. 모델 목록·주간 사용량 조회도 공책 차례와 별개예요. |

대체 실행의 `-C`는 작업 폴더를 지정하고 `--skip-git-repo-check`는 Git 저장소 밖에서도 실행을 허용해요. `--json`, `--output-schema`, `--output-last-message`는 활동과 최종 응답을 공책에 전달하는 형식을 정해요. app-server 경로에서는 같은 목적에 JSON-RPC와 `outputSchema`를 사용해요. 구현 합의의 명령 검증기는 별도 `command/exec` 호출에서 쓰기 범위를 실행 사본으로 정하고 네트워크를 꺼요. [검증 실행기](../build-sandbox.mjs)

#### 데스크톱 Claude와 달라지는 실행 설정

Windows의 Claude Code 2.1.318로 확인했어요. [CLI 실행](../cli.mjs)

| 항목 | Desks의 설정과 영향 |
|---|---|
| 훅과 스킬 셸 실행 | 작업 분류, 합의 리뷰·외부 요청 분석(격리 리뷰), 구현 합의만 `disableAllHooks`와 `disableSkillShellExecution`을 전달해요([cli.mjs](../cli.mjs)의 `sealed`). 대화·설계, 방향 비교·설계 합의, 일반 리뷰, 구현은 사용자·프로젝트·플러그인 훅과 스킬 본문의 명령 실행을 따라요. 포니테일처럼 세션 시작 훅으로 규칙을 넣는 플러그인이 자동 적용되고, 훅과 스킬 명령은 승인 심사를 거치지 않아 프로젝트 안팎에 파일을 만들 수도 있어요. 대화·설계와 리뷰에서 쓰는 `Bash` 도구는 승인 심사를 거쳐요. 훅이 넣은 규칙은 같은 좌석의 세션을 재개할 때 문맥에 남아 있을 수 있어요. |
| 스킬 안내 | 작업 분류와 격리 리뷰를 뺀 실행에 `--append-system-prompt`를 전달해요. `$이름`으로 요청한 스킬은 `Skill` 도구로 부르고, 이름이 없어도 작업과 설명이 맞는 스킬은 답하기 전에 먼저 부르라는 안내예요. |
| 웹 | 일반 공책과 방향 비교·설계 합의에서 `WebSearch`·`WebFetch`를 허용하고 검색어와 주소를 상세 활동에 저장해요. `Agent`가 있으면 CLI가 페이지 읽기를 하위 에이전트에게 맡길 수 있어요. |
| 하위 에이전트 | 최상위 `Agent` 호출 시도를 한 번 세고 상세 활동에 `하위 에이전트 호출 시도`를 남겨요. 결과 이벤트가 오면 `하위 에이전트 결과 수신` 또는 `하위 에이전트 호출 실패`를 남기고, 출력을 다 읽을 때까지 결과가 없으면 `하위 에이전트 결과 미확인`을 한 번 남겨요. 집계용 기록은 `activityType='subagent'`로 저장하고, 실행의 `subagentCount`와 `/api/skills`의 `subagents`로 읽어 스킬 목록에 표시해요. 하위 에이전트의 도구 사용은 `하위 에이전트 ·`로 시작하는 상세 활동에 저장해요. 집계 범위는 최상위 호출이며 하위 에이전트의 본문과 스킬은 집계에서 제외해요. 프로젝트 에이전트가 `Edit`·`Write`를 선언해도 실행의 `--tools` 범위를 넘지 못해요. |
| 백그라운드 작업 | `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`을 전달해요. 백그라운드 작업이 남으면 중간 결과로 차례가 끝날 수 있어요. 하위 에이전트와 명령은 끝날 때까지 기다려요. |
| 실행 중 추가 지시 | CLI가 지시를 읽으면 같은 `uuid`로 되돌려 보내고, 그때 `전달됨`으로 바꿔요. 도구 실행이 길면 `전달 중`에 머물러요. 결과와 엇갈린 지시는 다음 결과까지 기다리고, 읽기 전에 끝나면 `전달 미확인`으로 남아요. 방향 비교와 설계·구현 합의에는 사용하지 않아요. |
| 그대로 제한되는 기능 | Claude의 MCP 설정에는 해당 실행에 필요한 Desks 도구만 연결해요. 외부 커넥터, 브라우저·컴퓨터 조작, PowerShell 도구, 실행 중 승인 화면은 제공하지 않아요. 프롬프트가 역할 안내로 시작해서 슬래시 명령도 해석되지 않아요. |

## HTTP API

화면은 기본 주소 `http://127.0.0.1:43817`의 API를 사용해요. 상태 스냅샷은 화면을 그릴 요약이고, 단계 원문·검증 근거·변경 파일은 선택할 때 읽어요. 일반 POST는 JSON(최대 512 KiB)이고 첨부 업로드는 원본 바이트(파일당 최대 4 MiB)예요.

| 메서드 | 경로 | 설명 |
|---|---|---|
| GET | `/api/health` | `{app:'Desks', protocol, language}` |
| GET | `/api/state?deskId=` | 전체 상태 스냅샷(요약형) + `providers` |
| GET | `/api/events` | SSE. 책상 상태 변경은 `change`, 필요 목록이나 설치 확인 결과 변경은 `extensions`로 알려요. 열린 메뉴는 선택 중인 환경의 저장 결과를 다시 읽어요. |
| GET | `/api/extensions?scope=` | 공통 등록 목록과 선택한 환경에 저장된 확인 결과를 읽어요. |
| POST | `/api/addExtension` · `/api/removeExtension` | 필요 항목을 등록하거나 목록에서 제거해요. |
| POST | `/api/checkExtensions` | 창은 `background: true`로 요청하고 접수 즉시 202를 받아요. 서버는 환경별로 진행 중인 조회를 공유하고, 완료 시 목록과 확인 상태를 저장한 뒤 SSE로 알려요. |
| GET | `/api/activities?runId=&after=` | 실행 상세 활동(100건 단위 페이지) |
| GET | `/api/run-usage?runId=` | 해당 차례의 CLI 호출별 토큰·캐시 수치, 단계, 세션 재개 여부와 시작 입력의 문자 수·첨부 메타데이터. 로컬 SQLite의 `cliUsage`에서 조회해요. |
| GET | `/api/progress?runId=&after=` | 해당 순번 이후의 진행 설명과 방향 비교 단계(최대 100건) |
| GET | `/api/designStep?id=` · `/api/ledger?runId=` | 방향 비교·설계 합의의 단계 상세와 설계 합의의 전체 쟁점 원장 |
| GET | `/api/buildDetail?runId=&deskId=` | 구현 합의 기록 목록. 기록 ID, 비교 방식, 파일 경로 또는 단위 번호로 판본 상세와 인수 근거를 조회해요. |
| GET | `/api/entry?id=` | 기록 하나와 전체 변경본 |
| GET | `/api/attachment?id=&deskId=` | 첨부 원본 |
| GET | `/api/project-file?projectId=&path=` | 등록한 프로젝트의 현재 파일을 열어요. `.md`는 제목 링크와 프로젝트 이미지를 갖춘 문서로 표시하고, `line`을 지정하면 텍스트 원문의 해당 줄을 강조해요. 이미지와 WAV는 원래 미디어 형식으로 제공해요. |
| GET | `/api/weekly-usage` | 주간 사용률(5분 캐시) |
| POST | `/api/upload?deskId=&name=` | 첨부 업로드(원본 바이트, 최대 4 MiB) |
| POST | `/api/{operation}` | `createProject` `createTask` `updateDesk` `setSeat` `submit` `answer` `complete` `decide` `move` `discard` `removeUpload` → 같은 이름의 `Store` 메서드 |
| POST | `/api/defer` | `deskId`, `revision`, `deferred`로 작업 공책을 서랍에 넣거나 꺼내요. 작업의 `deferredAt`과 이동 기록을 함께 저장해요. |
| POST | `/api/startDesign` · `/api/resumeDesign` | 방향 비교·설계 합의 시작, 질문 답변, 단계 재시도와 새 회차 시작 |
| POST | `/api/startBuild` · `/api/buildAction` | 구현 합의 시작과 진행 중 지시·답변·권한·직접 확인·병합·인수 처리 |
| POST | `/api/supplement` | 추가 지시(필요하면 실행 중 CLI에 전달) |
| POST | `/api/cancel` | 실행 중단 또는 대기 취소 |
| POST | `/api/resolve` | `uncertain` 실행의 종료 확인 |
| POST | `/api/folder` | Windows 폴더 선택 대화상자 |
| POST | `/api/language` | `{"language":"ko"}` 또는 `{"language":"en"}`으로 표시 언어 변경 |
| POST | `/api/revealAudio` | 등록한 프로젝트의 WAV 파일을 Windows 탐색기에서 선택 |
| POST | `/api/reprobe` | CLI 다시 탐색 |

## 보안 경계

- 서버는 `127.0.0.1`에 바인딩해요. 등록된 `Host`와 요청 URL의 출처를 대조하고, `Origin` 헤더가 있으면 같은 출처인지 확인해요. `Sec-Fetch-Site: cross-site` 요청은 거절해요. 응답에는 CSP와 `nosniff`를 붙여요.
- WebView2는 자기 출처 밖으로 이동하지 않고, 외부 링크는 기본 브라우저로 열어요.
- AI 응답 Markdown에서 원문 HTML은 이스케이프해요. 프로젝트 링크는 서버에서 실제 경로와 등록 폴더 경계를 확인하고 허용한 파일을 열어요. 작은 지원 이미지는 공책에 미리 표시하고, 2 MiB를 넘는 이미지는 원본 링크로 열어요. [렌더러](../public/response.js) · [서버](../server.mjs)
- 첨부는 확장자와 매직 바이트를 함께 확인하고, 파일 이름을 경로나 명령에 쓰지 않아요. 다른 책상의 첨부 ID는 거절해요.
- 변경본 수집은 `.env`, `.npmrc`, 개인 키·인증서 파일 내용을 제외하고, 심볼릭 링크를 따라가지 않아요.
- 활동과 진행 설명을 저장할 때 Bearer 인증값, `sk-` 키, `password`, `api_key`, `token`에 할당된 값을 가리고 4,000자로 제한해요. 기존 활동 기록은 원래 분류와 내용을 유지해요.
- 파일 접근 권한은 각 CLI의 샌드박스·도구 제한을 따르며, 사용자의 결정 답변으로 권한이 늘어나지 않아요.
