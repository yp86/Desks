# Desks 아키텍처

한국어 · [English](ARCHITECTURE.en.md) · [설치와 검사](DEVELOPMENT.md) · [기능별 코드 찾기](AI-ARCHITECTURE.md)

## 전체 구성

Windows 앱과 브라우저는 같은 로컬 서버를 사용해요. [C# 서버](../features/api/backend/Desks.Server.csproj)가 .NET 10에서 HTTP, SQLite와 작업 실행을 맡아요. 모델 호출은 사용자가 로그인한 Codex·Claude Code CLI에 전달해요.

```mermaid
flowchart TD
  Desk["Desks.exe · WebView2"] --> UI["TypeScript → generated/"]
  Browser["Browser"] --> UI
  UI -->|HTTP / SSE| API["Desks.Server · Kestrel"]
  MCP["desks-local · stdio"] -->|HTTP| API
  API --> Store["Store"]
  API --> Pool["WorkerPool / RunScheduler"]
  Pool --> Store
  Store --> DB[("desks.sqlite")]
  Pool --> CLI["Codex CLI / Claude Code"]
  Pool --> Git["Git / snapshots"]
  Pool --> Build["BuildRunner"]
  Build --> Copies[("desks.sqlite.builds")]
  Build --> Apply["EditProtection / ExclusiveApply"]
  Apply --> Folder[("Workspace")]
  Git --> Folder
  CLI --> Folder
```

- 각 기능의 `backend/`에 서버 코드가 있어요. [파일 접근 라이브러리](../features/files/backend/Desks.Files.csproj)는 별도로 빌드하고 서버에 SQL, 응답 스키마, 번역과 화면 자산 목록을 포함해요.
- [화면](../features/screen/app.ts)과 [로컬 MCP](../features/local/client.ts)는 [TypeScript 계약](../features/protocol/README.md)을 공유해요. 브라우저는 `generated/`의 JS를 읽어요. TS 변경 후 `npm run build:ts`로 출력을 갱신하세요.
- Node.js는 개발 도구·검사, 선택형 MCP, npm으로 설치한 CLI와 일부 프로젝트 명령에 필요해요. Windows 앱과 서버 자체는 .NET에서 실행돼요.

## 프로세스와 시작 순서

1. [Desks.cmd](../Desks.cmd)와 `npm start`는 [시작 스크립트](../desktop/Restart-Desks.ps1)로 같은 경로의 창을 복원하거나 앱과 서버를 Release로 빌드해요. [Windows 앱](../desktop/Program.cs)이 `Desks.Server.exe --native-host`를 시작해요.
2. [호스트](../features/desktop/backend/NativeHost.cs)는 기본 주소 `http://127.0.0.1:43817/api/health`의 앱 이름과 프로토콜을 확인해요. 호환되면 `SHARED`와 주소를 출력하고 새 프로세스만 종료해요. 기존 서버의 수명은 원래 실행 주체가 관리해요.
3. 새 서버는 [Store](../features/storage/backend/Store.cs)에서 DB 소유권을 얻고 이관해요. [Server.Run](../features/protocol/backend/Server.cs)이 CLI를 준비하고 포트를 연 뒤 백그라운드 작업, 중단된 실행, 외부 발행과 병합을 복구해요. 이때까지 요청을 차단해요.
4. 주소를 확정하고 실행 큐와 연결 작업을 시작하면 호스트가 `OWNED`와 주소를 출력해요. 부모 입력 파이프가 닫히면 새 작업 접수를 멈추고 실행·구독을 정리한 뒤 DB를 닫아요.

[콘솔 진입점](../features/api/backend/Program.cs)은 Ctrl+C로 종료해요. 별도 DB와 자동 포트를 쓰려면 `--db <파일> --port 0`을 지정하세요. `--no-providers`는 설치된 AI CLI 탐색을 꺼요.

## 데이터 모델

기본 DB는 `%LOCALAPPDATA%\Desks\desks.sqlite`예요. 서버 하나가 `.owner`에 `BEGIN EXCLUSIVE` 잠금을 잡아요. [이관](../features/storage/backend/Migration.cs)은 SQLite 버전 표식과 기존 구조를 확인해요. DB는 WAL과 외래 키를 사용해요. 기능별 `Store` 부분 클래스는 데이터 연결 하나를 공유하고, 변경은 동기 트랜잭션에서 처리해요. CLI·네트워크·Git 응답은 트랜잭션 밖에서 기다려요.

| 확인할 내용 | 저장 위치와 조건 |
|---|---|
| [공책](../features/storage/backend/Notebook.sql) | `projects`가 기본 폴더를, `tasks`가 담당자·판본·선택 저장소를 보관해요. 프로젝트 설정은 프로젝트 ID, 일감의 실행과 기록은 일감 ID를 `deskId`로 써요. |
| [AI 설정](../features/providers/backend/SeatSettings.cs) | `seats`에 책상·AI별 세션과 마지막 전달 위치를 저장해요. `modelSettings`에서 호출 종류별 모델·추론 강도를 선택해요. |
| [실행](../features/execution/backend/Queue.cs) | `runs.requestId`는 고유해요. `active_desk`는 책상별 대기·실행·종료 미확인 한 건, `open_question`은 열린 질문 한 건으로 제한해요. |
| [기록](../features/storage/backend/Snapshot.cs) | `entries`는 순번과 변경 경로 요약, `entryArtifacts`는 변경본 전체, `attachments`는 원본 바이트를 보관해요. `cliUsage`는 실행 안의 호출별 사용량이에요. |
| [구현 합의](../features/storage/backend/Build.sql) | `buildRuns`에 진행 상태, `buildRecords`에 판본·근거, `buildReceipts`에 응답 처리 이력을 남겨요. 파일 본문은 `desks.sqlite.builds`에 보관해요. |

백업할 때 서버를 종료하고 같은 시점의 DB와 보관 폴더를 함께 복사하세요. [저장 위치와 복구](USER-GUIDE.md#저장-위치와-복구)

## 실행 수명 주기

1. **접수** — [전송 계획](../features/screen/send-plan.ts)은 응답 전 새로고침해도 원래 요청 ID와 본문으로 접수를 확인해요. [Store.Submit](../features/execution/backend/Queue.cs)은 같은 지시와 첨부면 기존 실행을 반환하고, 같은 ID의 다른 내용은 거절해요. 새 요청은 지시, 첨부 연결, 작업 폴더, 실행과 공책 판본을 함께 저장해요.
2. **예약** — [실행 큐](../features/execution/backend/RunScheduler.cs)는 [점유 판정](../features/execution/backend/Claim.cs)과 실행 등록을 한 번에 처리해요. 같은 폴더와 상하위 경로에서 일반 구현끼리 또는 구현과 프로젝트 리뷰가 겹치지 않도록 해요. 구현 합의의 점유와 병합 잠금도 확인해요.
3. **실행** — [Worker](../features/execution/backend/Worker.cs)가 일반 작업·협업 차례·구현 합의를 구분해요. `auto`는 임시 폴더에서 [종류를 분류](../features/providers/backend/Routing.cs)한 뒤 같은 실행을 다시 대기열에 넣어요. 실제 차례는 접수 당시 저장한 역할별 설정을 사용해요.
4. **정산** — 일반 실행의 [Finish](../features/execution/backend/Finish.cs)는 결과·질문·좌석 커서·후속 예약을 한 트랜잭션에 기록해요. 질문에 답하면 새 실행을 만들어요. 끝난 실행의 늦은 응답은 무시해요. [작업 흐름](../features/flow/README.md)은 보류 지시와 중단 상태를 확인하고 다음 단계를 예약해요.

### 공책 문맥과 변경본

[프롬프트](../features/notebook/backend/Prompt.cs)는 좌석이 마지막으로 받은 기록 이후의 대화와 바뀐 결정·목표를 전달해요. [참조 공책](../features/notebook/backend/References.cs)은 전송 시점에 고정하고, 등록한 참고 폴더는 실행별 조회 도구로 읽어요. [작업 방식](../features/patterns/README.md)은 이번 사용자 지시와 유효한 프로젝트 결정 다음에 적용해요.

[ProviderRunner](../features/providers/backend/ProviderRunner.cs)는 재개할 수 없는 세션에 대해 공책 문맥을 복원해 새 세션으로 한 번 재시도해요. 독립 리뷰는 새 세션에서 선택한 자료를 검토하고 일반 좌석의 커서를 보존해요.

일반 구현은 작업 폴더를 직접 수정해요. [변경본 수집](../features/snapshot/README.md)은 실행 전 커밋과 미커밋 파일을 기준으로 종료 시점의 차이를 저장해요. 도중에 오류가 나도 이미 수정한 파일이 있을 수 있어요. Git 원본을 읽을 때 수집 한 번에 한 프로세스를 재사용하고 실패하면 개별 조회로 전환해요.

### 추가 지시

[일반 실행](../features/execution/backend/Supplements.cs)은 대기 중인 지시에 `append`를 붙여요. 실행 중 `steer`는 CLI 수신 확인에 따라 `delivered` 또는 `unconfirmed`가 돼요. `next`는 성공한 차례 뒤에, `replace`는 취소 또는 완료 후 우선 예약해요. 예약하지 못한 지시는 `held`로 남겨요. 협업은 각 단계의 카드에서 답해요.

### 협업

공책 한 건을 점유한 채 `jointDesigns`에 시작 조건을, `designSteps`에 차례별 판본·상태·시도를 저장해요.

| 모드 | 진행 조건 |
|---|---|
| [방향 비교](../features/consensus/backend/Turns.cs) | 두 원안, 교차 리뷰와 종합을 한 실행에 기록해요. |
| [가리고 고르기](../features/consensus/backend/Design.cs) | 두 제안을 익명으로 표시해요. 선택 전 작성자·사용량을 숨기고 선택 결과를 저장해요. |
| [설계 합의](../features/consensus/backend/Issues.cs) | 수정된 전체 판본은 상대 좌석이 다시 동의해야 해요. 쟁점과 사용자 결정을 다음 차례에 전달해요. |
| [합의 리뷰](../features/consensus/backend/ReviewRounds.cs) | [고정한 자료](../features/consensus/backend/ReviewMaterials.cs)와 직전 두 답변을 기준으로 양쪽 응답이 모일 때마다 쟁점 원장을 갱신해요. |

### 구현 합의

1. [실행기](../features/build/backend/BuildRunner.cs)는 작업 단위와 완료 기준을 검토한 뒤 [작업본](../features/build/backend/BuildWorkspace.cs)에서 구현해요. 계획 미리보기를 켜면 진행 전 사용자 확인을 기다려요.
2. [원본 반영](../features/build/backend/Publish.cs) 직전에 대상·판본·권한을 기록하고 파일마다 실제 내용을 다시 확인해요. [사용자 편집](../features/edits/README.md)을 침범하는 변경은 보류하고 제안과 원본을 따로 보존해요.
3. [검토 근거](../features/build/backend/ReviewProofs.cs)는 현재 시도·제출 판본·검증 입력·기준에 연결해요. `inspect`는 고정 파일, `command`는 격리 사본에서 검증해요. `userCheck`는 사용자의 판정만 인정해요. 필수 기준 실패는 승인을 막고, 미실시 수동 확인은 [후속 항목](../features/build/backend/FollowUps.cs)에 남겨요.

### 중단과 복구

- [중단](../features/execution/backend/Stop.cs) 시 대기 중인 실행은 취소하고, 실행 중인 시도는 종료와 반영 결과를 확인해요. 이전 시도가 뒤늦게 끝나도 새 시도의 등록은 유지해요. [Windows 프로세스 관리](../features/execution/backend/WindowsJob.cs)
- [재시작](../features/storage/backend/Recovery.cs) 시 중단된 일반 구현은 `uncertain`으로 폴더를 점유해요. 프로세스 종료와 파일 상태를 확인한 뒤 `resolve`로 해제해요. 중단된 일반 읽기 작업은 실패로 기록해요.
- [구현 합의 복구](../features/build/backend/IntentRecovery.cs)는 이미 쓴 파일과 외부 편집을 대조해요. 부분 반영이나 종료 미확인이 남으면 점유를 유지해요. [워크트리 병합](../features/workspaces/README.md)도 두 폴더의 잠금과 실제 Git 상태를 확인해요.
- [외부 요청](../features/requests/README.md)은 수락과 발행을 구분해요. 발행 결과가 불명확하면 원래 확인 번호와 원본을 대조해요. 접수 시 상태가 비어 있으면 [자동 접수](../features/requests/backend/Polling.cs)가 상태와 접수 댓글을 발행해요. 복구할 때는 저장한 발행 키를 사용해요.

## CLI 연결

[실행 인자](../features/providers/backend/Arguments.cs)와 [Codex 스레드 설정](../features/providers/backend/CodexTurn.cs)은 역할에 따라 달라요.

| 역할 | Codex | Claude Code |
|---|---|---|
| 대화·설계 | `workspace-write`, `on-request`, `auto_review`. 역할 지시로 편집을 제한해요. | `auto` 모드에서 읽기·Bash·스킬·웹·하위 에이전트를 허용해요. |
| 일반 구현 | 작업 폴더에서 편집·검증해요. | `Edit`, `Write`를 추가해요. |
| [일반 리뷰](../features/notebook/backend/Answers.cs) | `review`와 `projectReview`에 `read-only`, `never`를 적용해요. | `default` 모드에서 [Bash 검사](../features/providers/backend/ReviewGuard.cs)가 조회 명령만 허용해요. |
| 구현 합의 | 읽기 전용 app-server에서 셸과 웹 검색을 끄고 단계별 Desks 도구를 사용해요. | 읽기·검색·스킬과 단계별 Desks 도구를 제공해요. |

[호출 경로](../features/providers/backend/Invocation.cs)에서 Codex는 실시간 제어가 있으면 app-server를 사용해요. 구현 합의 외에는 초기 연결이 호환되지 않을 때 `exec --json`으로 전환할 수 있어요. Claude는 `stream-json`을 사용하고 [실시간 입력](../features/providers/backend/ClaudeInput.cs)은 같은 UUID의 응답으로 수신을 확인해요.

Codex에는 훅·앱·컴퓨터·브라우저 조작 비활성 옵션을 전달해요. Claude는 `--strict-mcp-config`를 사용해요. 분류·격리된 합의 리뷰·외부 요청 분석·구현 합의에서는 훅과 스킬의 셸 실행을 꺼요. 다른 호출은 사용자·프로젝트 훅의 영향도 받을 수 있어요. [사용량](../features/usage/README.md)은 호출별로 기록하고 주간 잔여량을 별도로 조회해요.

## HTTP API

[조회](../features/api/backend/Routes.cs)와 [명령](../features/api/backend/Commands.cs)의 전체 목록은 [응답 타입](../features/protocol/api.ts)과 [요청 본문](../features/protocol/commands.ts)에 대응해요.

- `GET /api/state?deskId=`는 요약을 반환해요. 상세 변경본·설계 차례·검토 근거는 `entry`, `designStep`, `buildDetail`에서 필요할 때 읽어요.
- [SSE](../features/api/backend/Events.cs)의 `change`와 `extensions`는 갱신 신호예요. [화면](../features/screen/state.ts)은 이동한 공책에 이전 응답이 덮이지 않도록 해요.
- `POST /api/{명령}`은 일반 JSON 512 KiB, `mergeAction`·`editWorkPattern`은 4 MiB까지 받아요. `upload`는 파일당 4 MiB까지 원본 바이트를 받아요. `202`는 백그라운드 작업 접수를 뜻해요.

## 보안 경계

- [HTTP 처리기](../features/api/backend/Handler.cs)는 루프백 주소와 Host, 전달된 Origin을 대조하고 교차 사이트 요청을 거절해요. 정적 파일은 [공개 목록](../features/api/backend/assets.json)을 따르고 [이전 주소](../features/api/backend/asset-aliases.json)는 정식 경로로 연결해요.
- [응답 표시](../features/notebook/response.ts)는 HTML을 이스케이프해요. [파일 링크](../features/files/backend/FileLinks.cs)는 실제 경로와 등록 폴더를 대조해요. [첨부](../features/notebook/backend/Attachments.cs)는 소유 공책·크기·형식을 확인해요.
- [파일 접근](../features/files/README.md)은 참고 읽기, 변경본 수집과 구현용 보관의 규칙을 구분해요. 비공개 파일의 본문은 변경본에서 제외해요. CLI 자체의 접근 범위는 실행별 샌드박스와 도구 설정을 따르므로 결정에 답해도 권한이 늘어나지 않아요.
