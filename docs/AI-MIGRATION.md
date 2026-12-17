# C#·TypeScript 이관과 복구

[설치와 실행](DEVELOPMENT.md) · [현재 구조](ARCHITECTURE.md) · [판본별 검증 기록](AI-PROGRESS.md)

## 전환 결과

기본 서버는 .NET 10과 SQLite를 사용해요. Windows 창은 WebView2로 컴파일된 화면을 열어요. 저장소에 `generated/`가 포함되어 있어 앱 실행에는 Node.js 설치가 필요 없어요. 개발 도구·테스트와 선택형 로컬 MCP는 Node.js 22.17 이상을 사용해요. [서버 진입점](../features/api/backend/Program.cs) · [Windows 호스트](../features/desktop/README.md) · [MCP](../features/local/README.md)

## 기존 공책에서 전환하기

1. 실행·파일 반영·병합·외부 발행의 완료 여부를 확인하고 트레이에서 앱을 종료해요. 콘솔에서 실행한 서버는 해당 창에서 **Ctrl+C**로 종료해요. 같은 프로토콜을 사용하는 이전 서버가 열려 있으면 Windows 앱이 그 서버를 공유할 수 있어요.
2. 복구 지점을 보관하려면 종료한 상태에서 [전체 데이터 폴더](USER-GUIDE.md#저장-위치와-복구)를 별도 위치에 복사해요. 공책과 `desks.sqlite.builds`의 파일 본문은 같은 시점의 세트로 유지해요. 프로젝트에 직접 쓴 파일·Git·외부 서비스의 상태는 별도로 확인하세요.
3. 저장소 루트에서 `.\Desks.cmd`로 시작해요. 기존 경로 `%LOCALAPPDATA%\Desks\desks.sqlite`를 그대로 사용해요. 새 서버가 소유권을 얻은 뒤 스키마를 확인하고 이전 실행·발행·병합을 복구해요. `uncertain`과 부분 반영 기록은 실제 프로세스와 파일 상태를 확인한 뒤 처리하세요.
4. 사용자 데이터를 열지 않고 확인하려면 [임시 공책 실행 방법](DEVELOPMENT.md#임시-공책으로-확인하기)을 사용하세요. `--port 0`은 현재 실행 중인 기본 서버와 분리할 때도 유용해요.

## 호환성을 확인하는 방법

| 확인 대상 | 검사 근거 |
|---|---|
| 기존 SQLite | [이전 공책 예제](../features/storage/fixtures/legacy-v6.sql)로 백업·두 번 열기·행과 무결성을 확인해요. [저장 검사](../test/taskdesk.test.mjs) · [첨부·변경본·재시작 화면](../test/browser-legacy.test.mjs) |
| 판정과 직렬화 | `npm run contracts -- interop`은 고정 사례를 검사하고 .NET을 거친 입력으로 다시 실행해요. [JSON 왕복](../test/contract-envelope.cs) · [편집 보호 대조](../features/edits/native.test.mjs) |
| 서버와 화면 | `npm run check:architecture`는 명령·조회 이름, 통신 상수, HTML 요소와 TS 출력을 대조해요. [명령 본문](../features/protocol/protocol.test.mjs) · [이전 공개 주소](../features/api/native.test.mjs) |
| 실행과 전송 | [실행 점유](../features/execution/README.md) · [외부 편집](../features/build/README.md) · [새로고침 뒤 원래 요청 확인](../test/browser.test.mjs) |

## 중단과 되돌리기

- 실행·발행 결과가 불명확하면 먼저 해당 시도와 공책·폴더 점유, 실제 파일·외부 수신 상태를 확인해요. 다른 버전의 서버로 같은 지시를 한 번 더 보내면 중복 반영될 수 있어요.
- 코드만 되돌리는 경우도 모든 서버를 정상 종료한 뒤 별도 checkout과 **복사한 DB**에서 먼저 확인해요. 언어 전환 직전 기준은 `d95841c`예요. 이전 버전이 변경된 데이터 형식을 안전하게 읽을 수 있다는 보장은 없어요.
- 데이터까지 되돌려야 하면 이후 작업을 별도로 보관하고 백업 시점의 DB와 관련 파일을 함께 복원해요. 이미 적용된 프로젝트 편집이나 외부 댓글은 공책 백업으로 취소되지 않아요. 종료가 확인되지 않은 실행의 잠금 파일을 지워 강제로 재개하지 마세요.
