# Desks 개발 가이드

한국어 · [English](DEVELOPMENT.en.md) · [사용 가이드](USER-GUIDE.md) · [아키텍처](ARCHITECTURE.md)

## 개발 환경

저장소 루트에서 PowerShell을 사용해요. Windows에 .NET 10 SDK, .NET 10 Desktop Runtime, Edge WebView2 Runtime과 Git을 준비하세요. Git 일괄 조회에는 `git cat-file --batch-command -Z`가 필요해요. 첫 .NET 빌드에서 NuGet 패키지를 복원해요.

앱은 저장소의 `generated/`를 읽어요. TypeScript 빌드·개발 도구·테스트에는 Node.js 22.17 이상과 npm이 필요해요. 새로 받은 저장소에서 `npm ci`로 [개발 의존성](../package.json)을 설치하세요. 선택형 로컬 MCP와 npm으로 설치한 AI CLI도 Node.js를 사용해요.

## 로컬 실행

| 목적 | 명령 |
|---|---|
| Windows 앱 | `.\Desks.cmd` 또는 `npm start` |
| 콘솔 서버 | `npm run serve` 또는 `dotnet run --project features/api/backend/Desks.Server.csproj -c Release --no-launch-profile` |
| Windows 앱과 서버 빌드 | `dotnet build desktop/Desks.csproj -c Release` |
| [검사기](../test/backend/Desks.Probe.csproj)와 [서버](../features/api/backend/Desks.Server.csproj) 빌드 | `npm run build:backend` |

기본 주소는 `http://127.0.0.1:43817`, DB는 `%LOCALAPPDATA%\Desks\desks.sqlite`예요. [시작 스크립트](../desktop/Restart-Desks.ps1)는 기존 창을 복원하거나 앱을 빌드해 열어요. 앱은 프로토콜이 맞는 서버를 공유해요. 앱이 시작한 서버는 트레이의 **Desks 종료**, 콘솔 서버는 **Ctrl+C**로 종료하세요.

실제 작업은 사용할 Codex CLI나 Claude Code에 로그인하세요. 두 좌석 협업에는 두 CLI가, Codex의 PDF 텍스트 추출에는 `pdftotext`가 필요해요.

### 임시 공책으로 확인하기

별도 DB와 자동 포트로 시작하고 CLI 탐색을 꺼요. 출력된 주소에 접속해 임시 프로젝트만 등록하세요.

```powershell
$sample = Join-Path ([IO.Path]::GetTempPath()) ("Desks-" + [Guid]::NewGuid().ToString("N"))
dotnet run --project features/api/backend/Desks.Server.csproj -c Release --no-launch-profile -- --db (Join-Path $sample 'test.sqlite') --port 0 --no-providers
```

테스트에서는 [서버 픽스처](../test/fixtures/server.mjs)의 `startDesks({dbPath, port:0})`에 임시 DB를 넘겨요. 반환된 `url`로 요청하고 종료 시 `close()`를 기다려요.

## 기능별 개발

1. `git status -sb`와 `npm run inspect`로 변경 상태와 기능을 확인해요. 예를 들어 `npm run focus -- files.path`는 파일명 판정 구현·예제·호출문을, `npm run inspect -- files`는 기능 의존성과 테스트를 보여줘요.
2. `npm run impact -- features/files/backend/FileNames.cs`는 지정한 경로, `npm run impact`는 HEAD 대비 변경과 미추적 파일의 영향을 분석해요. 선언과 정적 참조를 따르므로 HTTP·DB·프로세스 경계 양쪽도 검색하세요.
3. `features/<기능>/backend/`의 C#이나 포함 리소스를 바꾸면 서버를 다시 빌드하고 시작해요. [strict TypeScript](../tsconfig.json)는 `features/`에서 수정하고 `npm run build:ts`로 갱신한 `generated/`도 함께 반영하세요. 새 브라우저 모듈은 [공개 목록](../features/api/backend/assets.json)에 등록해요.
4. 새 기능은 [목록](../features/catalog.json)에 추가하고 기능 폴더에 `README.md`, 코드, 테스트와 [feature.json](../features/files/feature.json)을 둬요. 외부 파일 소유자는 `adapters`, 직접 의존성은 `dependsOn`, 부작용 없는 판정은 `policies`에 등록해요. 각 작업의 `at`·`example`·`caller`는 파일에서 한 번만 나오는 문구로 지정해요.

호환성이 바뀌면 [서버](../features/protocol/backend/Server.cs)와 [클라이언트](../features/protocol/version.ts)의 프로토콜 버전을 함께 갱신하고 기존 창의 연결을 확인해요. DB 스키마 변경은 신규 생성과 [기존 공책 이관](AI-MIGRATION.md)을 모두 확인하세요. [기능별 코드 위치와 변경 규칙](AI-ARCHITECTURE.md)

### C# 기능 경계

[C# 검사기](../tools/backend-graph.mjs)는 같은 기능의 부분 클래스 간 호출을 허용해요. 다른 기능을 직접 호출할 때는 호출하는 기능의 `dependsOn`을 확인하세요. 실제로 필요한 단방향 의존성은 등록하고, 순환이 생기면 공통 판정이나 계약을 분리해요.

[기존 예외](../tools/analysis/backend-dependencies.txt)는 호출 파일과 대상 파일의 쌍으로 관리해요. 참조가 사라지거나 정식 의존성이 되면 해당 줄을 지우세요. 중복·미사용·신규 예외는 실패해요. 한 쌍을 지우고 다른 쌍을 넣어도 실패해요.

[전환 당시 344쌍](../tools/analysis/backend-dependencies.initial.txt)은 해시로 보호하는 고정 기준입니다. 이 파일은 그대로 두고 `backend-dependencies.txt`만 줄이세요. 최초 커밋 전이나 Git 정보가 없는 배포본에서도 고정 기준 밖의 쌍은 허용하지 않아요.

Git 저장소에서는 로컬에 있는 `origin/main`, `main` 순으로 병합 기준을 찾아요. 다른 대상이면 검사 전에 PowerShell에서 `$env:DESKS_BASE_REF = 'origin/release'`처럼 로컬 참조를 지정하세요. 지정한 참조가 없으면 실패해요. 병합 기준에 목록이 있으면 해당 목록과 비교해요. 기준 브랜치가 없어도 현재 브랜치의 첫 번째 부모를 따라 최근 두 번 저장된 목록과 비교해 직전 변경에서 지운 예외의 복원을 막아요.

## 테스트

요청과 변경에 직접 해당하는 파일과 테스트 이름을 골라요. C#을 쓰는 테스트는 먼저 검사기를 빌드해요. 파일명 판정 예시는 다음과 같아요.

```powershell
npm run build:backend
node --test --test-name-pattern '^파일명 허용과 비공개 여부' features/files/files.test.mjs
```

결과에서 선택한 이름이 실제로 통과했는지 확인해요. 실패했거나 관련 호출부를 찾았을 때 해당 사례로 범위를 넓혀요. 편집 보호, 종료 미확인 시 점유 유지, 중복 시작 방지는 임시 프로젝트와 DB에서 검증하세요.

배포 문서의 로컬 링크와 제목 위치는 `node --test --test-name-pattern '^배포하는 개발 안내와 기능 문서' test/features.test.mjs`로 검사해요.

| 명령 | 검사 범위 |
|---|---|
| `npm run contracts -- check files.path` | 지정한 판정 사례. `check`를 `interop`으로 바꾸면 .NET 직렬화 왕복도 검사해요. |
| `npm run check:architecture` | 소유권·참조, 생성물, 공개 경로, C#과 TS의 명령·조회, 화면 요소와 전체 판정 사례 |
| `npm run verify -- files` | 구조 검사와 해당 기능의 테스트·등록된 회귀. `files.path`를 지정해도 `files` 전체를 검사해요. |
| `npm run verify -- changed` | 미커밋 변경과 영향받는 기능. `npm run verify:browser -- changed`는 등록된 화면 검사도 포함해요. |

**전체 검사는 사용자가 요청한 경우에만 실행하세요.** `changed`는 변경 없음·Git 정보 없음·미등록 경로에서 전체 기능으로 확대돼요. `npm run verify`는 전체 등록 기능을, `npm test`는 검사기 빌드 후 `test/*.test.mjs`와 `features/*/*.test.mjs`를 실행해요.

### 공유 테스트 등록

`test/*.test.mjs`에 사례를 추가할 때 담당 기능의 `features/<기능>/feature.json`에 파일 경로와 동작을 구분하는 이름 앞부분을 등록하세요. [providers 예시](../features/providers/feature.json)처럼 반복 테스트는 동작을 먼저 쓰고 바뀌는 값은 뒤에 붙여요. `features.test.mjs`와 `contracts.test.mjs`는 전체 기능 검증에서 파일 단위로 실행해요.

| 등록 항목 | 실행 조건 |
|---|---|
| `regression` | 해당 기능의 `verify`와 `verify:browser` |
| `browser` | 해당 기능의 `verify:browser` |
| `optional` | 실계정 등 [선택 조건](#실제-cli와-선택-검증)을 준비하고 파일과 이름을 지정해 별도 실행 |

한 기능만 검증해도 [등록 검사](../tools/test-map.mjs)는 모든 공유 파일의 선언을 읽어 파일·사례 누락, 이름 불일치와 실행 조건 중복을 찾아요. [실행 검사](../tools/verify-tests.mjs)는 선택한 파일에서 등록한 이름마다 실제 통과가 있는지 확인해요.

### 브라우저 자동화

기존 Playwright 모듈의 절대 경로를 `DESKS_PLAYWRIGHT`로 지정하세요. 설치된 Chromium 계열 브라우저를 쓰면 `DESKS_BROWSER`에 실행 파일 경로를 넣어요. 처음 준비할 때는 임시 폴더에 설치할 수 있어요.

```powershell
$browserTools = Join-Path ([IO.Path]::GetTempPath()) 'desks-browser-tools'
npm install --prefix $browserTools --no-save --package-lock=false playwright
& (Join-Path $browserTools 'node_modules/.bin/playwright.cmd') install chromium
$env:DESKS_PLAYWRIGHT = (Resolve-Path (Join-Path $browserTools 'node_modules/playwright')).Path
```

검사기 빌드 후 전송 중 새로고침은 `node --test --test-name-pattern '^서버가 지시를 받은 뒤 응답 전에 새로고침해도' test/browser.test.mjs`로 확인해요.

### 실제 CLI와 선택 검증

기본 [검사기](../test/backend/Program.cs)는 설치된 CLI를 찾지 않아요. 해당 검사를 선택한 셸에만 아래 변수를 설정하세요. `DESKS_NO_PROVIDERS=1`은 C# 서버·검사기의 CLI 탐색을 꺼요. 별도 Node.js MCP 검사는 `DESKS_CODEX_TEST_CLI`로 제어해요.

| 설정 | 검사 |
|---|---|
| `DESKS_LIVE_TEST=1`, `DESKS_LIVE_CODEX=1`, `DESKS_LIVE_CLAUDE=1` | [실계정](../test/live.test.mjs) 두 AI 인계 또는 각 CLI의 첨부·추가 지시·정지 |
| `DESKS_LIVE_JOINT=1`, `DESKS_BUILD_LIVE=1` | 실계정 [방향 비교](../test/joint-design.test.mjs) 또는 [구현 합의](../test/build-live.test.mjs) |
| `DESKS_BUILD_COMMAND=1` | Windows Codex 격리 실행기로 [구현 검증](../test/build.test.mjs)·[병합 검증](../test/worktree-merge-checks.test.mjs). 샌드박스 설치 창이 뜰 수 있어요. |
| `DESKS_MIGRATION_SOURCE` | [이관 검사](../test/taskdesk.test.mjs)에 쓸 DB 경로. 원본을 읽기 전용으로 열고 백업을 검사해요. 기본값은 [합성 공책](../features/storage/fixtures/legacy-v6.sql)이에요. |

실계정 검사는 모델 사용량이 발생해요. 두 AI 인계·방향 비교·구현 합의는 `DESKS_TEST_CODEX_MODEL`로 모델을 지정할 수 있어요. 인계 검사에서 `DESKS_LIVE_FIRST=claude`는 설계자를, `DESKS_TEST_TMP`는 임시 Git 상위 폴더를 지정해요.

### Windows 창과 트레이

앱을 종료하고 포트 43817을 비운 뒤 PowerShell 7.3 이상에서 실행해요. [창 검사](../test/windows-smoke.ps1)는 별도 프로필에서 CLI 탐색을 끄고 트레이 복원·알림·종료와 재시작을 확인해요.

```powershell
dotnet build desktop/Desks.csproj -c Release
npm run build:backend
pwsh -NoProfile -File ./test/windows-smoke.ps1
```

미니바만 확인할 때는 `dotnet run --file test/minibar-smoke.cs`를 실행해요.

## 직접 시작한 Codex에서 Desks 사용

Desks를 기본 포트로 열어 두고 저장소 루트에서 등록하세요. Desks가 시작한 Codex에서 운영 도구를 끄도록 등록명 `desks-local`을 유지해요.

```powershell
codex mcp add desks-local -- node (Resolve-Path ./desks-local.mjs).Path
$desksSkillRoot = Join-Path $env:USERPROFILE '.agents/skills'
New-Item -ItemType Directory -Force -Path $desksSkillRoot | Out-Null
Copy-Item -Recurse -LiteralPath ./skills/desks-work -Destination $desksSkillRoot
```

새 Codex 세션에서 `$desks-work`를 선택하거나 “Desks에서 내 차례 보여줘”라고 요청하세요. 새 지시·인수인계로 재개 가능한 흐름이 끝나거나 인수인계로 질문·보류 지시가 취소될 때는 30초 안에 승인해야 해요. 확인 창이 없거나 기존 흐름을 이어갈 때는 공책에서 진행해요.

도구 노출을 확인하려면 `DESKS_CODEX_TEST_CLI`에 Codex 실행 파일이나 npm 패키지의 `bin/codex.js` 절대 경로를 넣고 `node --test --test-name-pattern '^실제 Codex는 직접 실행에서만' test/desks-local.test.mjs`를 실행하세요. 직접 시작하면 4개, 내부 세션에는 0개가 표시돼요.
