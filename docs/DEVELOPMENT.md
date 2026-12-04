# Desks 개발 가이드

한국어 · [English](DEVELOPMENT.en.md)

저장소를 내려받은 뒤 `package.json`이 있는 폴더에서 아래 PowerShell 명령을 실행하세요. 공책을 만들고 AI에 작업을 맡기는 방법은 [사용 가이드](USER-GUIDE.md), 서버·데이터 구조와 실행 순서는 [아키텍처](ARCHITECTURE.md)에 있어요.

## 개발 환경

| 구성 요소 | 필요한 작업 |
|---|---|
| Node.js 22.17 이상, npm, Git | 로컬 서버 실행, 임시 SQLite와 Git 폴더를 사용하는 테스트, 프로젝트 변경 비교 |
| Windows, .NET 10 이상 SDK, .NET 10 Desktop Runtime, Edge WebView2 Runtime | WinForms 데스크톱 앱 빌드·실행. 첫 빌드에서 NuGet의 WebView2 패키지를 복원해요. |
| Codex CLI, Claude Code | 실제 AI 작업. 단독 작업은 사용할 CLI에, 두 좌석의 협업은 두 CLI 모두에 로그인하세요. |
| `pdftotext` | Codex에 보낼 PDF의 텍스트 추출 |
| PowerShell 7.3 이상 | 실제 Windows 창·트레이 스모크 테스트 실행 |

서버와 웹 화면은 저장소의 소스 및 정적 파일로 실행해요. 기본 실행과 단위 테스트에는 npm 패키지 설치나 프런트엔드 빌드 단계가 없어요. [실행 스크립트](../package.json) · [Windows 프로젝트](../desktop/Desks.csproj)

## 로컬 실행

| 목적 | 저장소 루트에서 실행 |
|---|---|
| Windows 앱 열기 | `npm start` 또는 `.\Desks.cmd` |
| 브라우저로 웹 화면 개발 | `npm run serve` 후 `http://127.0.0.1:43817` 열기 |
| Windows 앱만 빌드 | `dotnet build desktop/Desks.csproj -c Release` |
| 기본 테스트 | `npm test` |

`npm start`는 Release 앱이 없거나 네이티브 소스·프로젝트 설정·아이콘·포함된 아바타와 소리가 바뀌면 다시 빌드해요. 웹 파일을 수정한 뒤에는 페이지를 새로 고치세요. 서버 모듈을 수정하면 서버를 다시 시작하세요.

Windows에서 두 실행 방식의 기본 DB는 `%LOCALAPPDATA%\Desks\desks.sqlite`예요. 데스크톱 앱은 같은 포트에 호환되는 서버가 있으면 연결해요. 앱이 시작한 서버는 트레이의 **Desks 종료**, 콘솔에서 시작한 서버는 해당 콘솔의 **Ctrl+C**로 종료하세요. 테스트 코드에서는 `startDesks({dbPath, port: 0})`에 임시 DB 경로를 전달하고 반환된 `url`과 `close()`를 사용해요. [서버 진입점](../server.mjs) · [HTTP 테스트 예제](../test/server.test.mjs)

## 변경할 코드 찾기

| 바꾸려는 동작 | 시작할 파일 |
|---|---|
| 공책 상태, 저장, 복구, HTTP 요청 | [store.mjs](../store.mjs), [server.mjs](../server.mjs) |
| CLI 탐색·프롬프트·실행, Codex 세션, 변경본·첨부 수집 | [cli.mjs](../cli.mjs), [codex-turn.mjs](../codex-turn.mjs), [cli-snapshots.mjs](../cli-snapshots.mjs), [attachments.mjs](../attachments.mjs) |
| 제공자 설정, 스킬·플러그인 조회, 주간 사용량 | [provider-catalog.mjs](../provider-catalog.mjs), [extension-inventory.mjs](../extension-inventory.mjs), [weekly-usage.mjs](../weekly-usage.mjs) |
| 설계 합의의 판정·쟁점 원장, 판본과 좌석 표시 | [consensus.mjs](../consensus.mjs), [consensus-view.js](../public/consensus-view.js) |
| 구현 합의의 단계·응답 형식, 제출·검토 실행, 좌석에 제공하는 도구 | [build-state.mjs](../build-state.mjs), [build-output.mjs](../build-output.mjs), [build-runner.mjs](../build-runner.mjs), [build-tools.mjs](../build-tools.mjs) |
| 작업본 생성, 격리 명령, 원본 쓰기 제한 점검, 변경 적용, 자식 프로세스 종료 | [build-files.mjs](../build-files.mjs), [build-sandbox.mjs](../build-sandbox.mjs), [build-boundary.cs](../build-boundary.cs), [build-apply.ps1](../build-apply.ps1), [process-guard.mjs](../process-guard.mjs), [process-guard.ps1](../process-guard.ps1) |
| 웹 화면·공책 본문·프로젝트 Markdown 미리보기·좌석 동작 | [public/](../public), [app.js](../public/app.js), [response.js](../public/response.js), [document-preview.mjs](../document-preview.mjs), [seat-motion.js](../public/seat-motion.js) |
| Windows 창·트레이·작업 미니바·알림음 | [Program.cs](../desktop/Program.cs), [DeskTray.cs](../desktop/DeskTray.cs), [MiniBar.cs](../desktop/MiniBar.cs), [DeskSounds.cs](../desktop/DeskSounds.cs) |

좌석 스프라이트를 수정할 때는 [좌석 동작 미리보기](seated-preview.html)에서 캐릭터별로 동작을 골라 재생해 보세요.

## 테스트

`npm test`는 `test/*.test.mjs`를 모두 탐색해요. 선택 환경 변수를 설정하지 않은 기본 실행에서는 실제 모델을 호출하지 않아요. 파일 하나만 확인할 때는 다음처럼 실행하세요.

```powershell
node --test test/consensus.test.mjs
```

| 검증 대상 | 테스트 파일 |
|---|---|
| 공책·SQLite·실행 순서, HTTP, 첨부·재개·DB 이관 | [store](../test/store.test.mjs), [server](../test/server.test.mjs), [taskdesk](../test/taskdesk.test.mjs) |
| CLI 입력·출력, 스킬 사용 기록과 목록, 확장 목록, 주간 사용량 | [cli](../test/cli.test.mjs), [skills](../test/skills.test.mjs), [extensions](../test/extensions.test.mjs), [weekly-usage](../test/weekly-usage.test.mjs) |
| 호출별 입력·출력·캐시 사용량, 중단·재개와 상세 활동 표시 | [호출 집계](../test/invocation-usage.test.mjs), [상세 활동 화면](../test/browser-usage.test.mjs) |
| 방향 비교, 설계 합의, 구현 합의와 검증 근거 | [joint-design](../test/joint-design.test.mjs), [consensus](../test/consensus.test.mjs), [build](../test/build.test.mjs) |
| Markdown, 좌석 동작, 공책·알림·이미지·미니바의 웹 화면 | [response](../test/response.test.mjs), [seat-motion](../test/seat-motion.test.mjs), [browser](../test/browser.test.mjs) |
| 실제 계정의 CLI 왕복과 구현 합의 | [live](../test/live.test.mjs), [build-live](../test/build-live.test.mjs) |

### 브라우저 자동화

Windows에서 `dotnet run --file test/minibar-smoke.cs`를 실행하면 실제 미니바 컨트롤에 보류·복귀·새 응답을 순서대로 전달해 목록, 읽지 않음 표시와 효과음 선택을 검사해요.

브라우저 케이스는 Playwright로 Chromium을 실행해요. 다음 예시는 테스트 도구를 임시 폴더에 설치하고, 브라우저 케이스가 있는 파일들을 모의 AI로 확인해요. 선택 테스트 환경 변수가 설정되지 않은 새 PowerShell에서 실행하세요.

```powershell
$browserTools = Join-Path ([IO.Path]::GetTempPath()) 'desks-browser-tools'
npm install --prefix $browserTools --no-save --package-lock=false playwright
& (Join-Path $browserTools 'node_modules/.bin/playwright.cmd') install chromium
$env:DESKS_PLAYWRIGHT = (Resolve-Path (Join-Path $browserTools 'node_modules/playwright')).Path
node --test test/browser.test.mjs test/browser-usage.test.mjs test/extensions.test.mjs test/joint-design.test.mjs test/consensus.test.mjs test/build.test.mjs
```

이미 설치된 Chromium 계열 브라우저를 쓰려면 `DESKS_BROWSER`에 실행 파일의 절대 경로를 지정하세요. `DESKS_SCREENSHOT`, `DESKS_OFFICE_SCREENSHOT`, `DESKS_CONSENSUS_SCREENSHOT`에 각각 출력 파일 경로를 지정하면 해당 테스트가 공책·사무실·설계 합의 화면을 저장해요.

### 실제 CLI와 선택 검증

아래 스위치는 각각 독립적으로 작동해요. 처음 다섯 항목은 실제 모델을 호출해 로그인한 CLI의 사용량이 발생해요. 나머지 두 항목은 로컬 격리 실행기와 DB 이관을 확인해요.

| 설정 | 실행 파일 | 확인 범위 |
|---|---|---|
| `DESKS_LIVE_TEST=1` | `test/live.test.mjs` | 실제 두 계정의 설계 → 사용자 결정 → 구현 → 리뷰 |
| `DESKS_LIVE_CODEX=1` | `test/live.test.mjs` | 실제 Codex의 이미지·PDF 읽기, 실행 중 추가 지시와 정지 |
| `DESKS_LIVE_CLAUDE=1` | `test/live.test.mjs` | 실제 Claude의 이미지·PDF 읽기, 후속 지시 예약과 정지 |
| `DESKS_LIVE_JOINT=1` | `test/joint-design.test.mjs` | 실제 두 계정의 방향 비교, 교차 리뷰와 최종 정리 |
| `DESKS_BUILD_LIVE=1` | `test/build-live.test.mjs` | Windows에서 실제 두 계정이 구현자와 검토자를 바꿔 제출·수정·승인 |
| `DESKS_BUILD_COMMAND=1` | `test/build.test.mjs` | Windows Codex 격리 실행기에서 명령 실행·쓰기 경계·중단 검증. 모델 호출 없음 |
| `DESKS_MIGRATION_SOURCE` | `test/taskdesk.test.mjs` | 지정한 SQLite를 읽기 전용으로 열어 임시 백업에 이관을 적용하고 행·외래 키 보존 확인 |

예를 들어 방향 비교를 실계정으로 검증할 때는 다음 명령으로 자식 프로세스에만 스위치를 설정해요.

```powershell
cmd.exe /d /c "set DESKS_LIVE_JOINT=1&& node --test test/joint-design.test.mjs"
```

- `DESKS_TEST_CODEX_MODEL`로 일반 왕복·방향 비교·구현 합의 테스트에 사용할 Codex 모델을 지정할 수 있어요. 각 테스트 파일에서 기본값을 확인하세요.
- 일반 왕복은 기본적으로 Codex가 설계해요. `DESKS_LIVE_FIRST=claude`로 역할을 바꿀 수 있고, `DESKS_TEST_TMP`로 임시 Git 폴더의 상위 경로를 정할 수 있어요.

### Windows 창과 트레이

데스크톱 앱과 포트 43817을 사용하는 개발 서버를 모두 종료한 뒤 Windows 데스크톱 세션에서 실행하세요.

```powershell
dotnet build desktop/Desks.csproj -c Release
pwsh -NoProfile -File ./test/windows-smoke.ps1
```

테스트는 임시 앱 데이터와 WebView2 프로필을 사용해요. 트레이 최소화·복원, 알림에서 해당 공책 열기, 종료 후 서버 정리, 같은 공책의 재실행을 검증해요. [Windows 스모크 테스트](../test/windows-smoke.ps1)

## 코드를 바꿀 때

- 공책 상태는 `Store` 트랜잭션에서 갱신하고, 화면은 서버가 확정한 상태를 읽어요. 새 API가 단순 저장 작업이면 `server.mjs`의 `operations`에 연결하고, 실행 제어가 필요하면 요청 처리와 실행 펌프를 함께 확인하세요.
- 실행을 만드는 요청에는 중복 제출을 구분할 `requestId`를 두세요. 파일을 고치는 작업은 중단 후 복구 과정에서 이전 쓰기를 그대로 반복하지 않도록 처리하세요.
- DB 스키마를 바꾸면 신규 DB 생성과 기존 DB 이관을 함께 다루세요. `CREATE TABLE IF NOT EXISTS`는 기존 테이블의 열을 갱신하지 않아요. 열 추가, 단계 테이블 재구성 등 기존 행과 외래 키가 유지되는지 확인하세요.
- HTTP 호환성이 바뀌면 서버의 `protocol`, 웹 앱의 `version.protocol` 비교, HTTP 테스트의 `health.protocol` 기댓값을 함께 갱신하세요.
- 화면 문구는 한국어 해요체를 사용해요. 외부 코드·글꼴·에셋을 배포에 포함할 때는 해당 라이선스를 함께 유지하세요. [MIT 라이선스](../LICENSE) · [한국어 번역](../LICENSE.ko.md)
