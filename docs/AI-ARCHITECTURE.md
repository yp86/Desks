# Desks 코드 탐색

서버·저장·실행은 C#과 .NET 10, 화면·미리보기·로컬 MCP는 strict TypeScript로 작성해요. 기능별로 `features/<기능>/feature.json`에 구현·예제·호출부·검사 위치를 등록해요. [개발 환경](DEVELOPMENT.md) · [기능 목록](../features/catalog.json)

## 작업 이어하기

1. `git status -sb`로 기존 변경을 확인해요. `npm run inspect`에서 작업을 고르고 `npm run inspect -- screen.send`로 위치를 찾아요.
2. 개발 도구를 설치한 환경에서는 `npm run focus -- screen.send`로 구현·예제·호출문을 함께 읽어요. 필요한 경우에만 해당 기능의 README와 전체 파일을 열어요.
3. `npm run impact -- features/screen/send-plan.ts`로 참조하는 코드를 찾아요. C# 분석은 Roslyn을 써요. SQL·이벤트·주입된 함수·HTTP 계약은 호출하는 쪽과 받는 쪽을 직접 확인해요.
4. TypeScript를 바꾸면 `npm run build:ts`로 `generated/`를 갱신해요. 바꾼 동작에 맞는 파일과 테스트 이름을 골라 [검사](DEVELOPMENT.md)해요.

## 변경할 위치

| 증상 | 먼저 볼 작업 | 함께 확인할 조건 |
|---|---|---|
| 전송 결과가 불명확함 | `screen.send`, `storage.identity` | 새로고침 후 원래 요청 ID·본문·첨부로 재확인 |
| CLI가 멈추거나 추가 지시가 누락됨 | `providers.stream`, `providers.steer`, `execution.pipeline` | 첫 입력과 출력 동시 처리, 세션 복원, 취소 시 종료 확인 |
| 이전 공책의 결과나 알림이 보임 | `screen.refresh`, `screen.attention` | 늦은 응답, 공책 전환, 여러 창 |
| 파일 추천·열기·보관이 다름 | `files.path`, `files.read`, `files.archive` | 비공개 경로, 열린 핸들, 링크 교체 |
| 변경본이나 사용자 편집이 사라짐 | `edits.protect`, `snapshot.git`, `snapshot.view` | 삭제 양쪽 경계, 고정 커밋, 빈 파일과 생략된 본문 |
| 취소·재시작 뒤 실행이 막힘 | `execution.lease`, `execution.result`, `workspaces.locks` | 종료 확인, 늦은 응답, 점유 이전 |
| 적용·발행 결과가 불명확함 | `build.intent`, `build.receipt`, `requests.publish` | 실제 파일, 부분 적용, 저장한 발행 키 |
| 서버와 화면이 다른 값을 사용함 | `api.command`, `protocol.command`, `screen.request` | 명령 이름·본문·응답과 오류 처리 |

## 구조를 유지하는 규칙

- **기능 경계**는 직접 호출하는 기능의 `dependsOn`에 등록해요. C#의 기존 예외를 줄일 때는 [기준 브랜치 비교](DEVELOPMENT.md#c-기능-경계)를 확인하세요.
- **공유 테스트**는 동작별로 구분되는 이름을 [검사 조건별로 등록](DEVELOPMENT.md#공유-테스트-등록)해요. [Codex 스킬 검사](../test/skills.test.mjs)처럼 동작 이름 뒤에 실행 경로를 붙이면 여러 경로를 함께 검사할 수 있어요.

- **판정**은 입출력 사례로 고정하고 파일·시계·DB 접근은 호출자가 맡아요. 작업 표식은 고유한 코드나 테스트 이름을 써요. [판정 사례](../tools/contract-cases.mjs) · [기능 검사](../tools/feature-map.mjs)
- **저장과 실행**은 기능별로 나눈 [Store](../features/storage/backend/Store.cs)와 [실행 큐](../features/execution/backend/RunScheduler.cs)가 맡아요. Git·CLI·네트워크를 기다리는 작업은 동기 트랜잭션 밖에서 처리해요.
- **통신**을 바꿀 때는 [서버 명령](../features/api/backend/Commands.cs), [명령 타입](../features/protocol/commands.ts), [조회·응답](../features/protocol/api.ts)과 화면·로컬 도구의 호출을 대조해요. 정적 검사가 놓칠 수 있는 필드 유효성과 오류 코드는 실제 요청 사례로 확인해요.

다른 프로젝트에서는 [독립 설계 원칙과 에이전트 지침 양식](AI-DESIGN-PRINCIPLES.md)을 복사해 사용할 수 있어요. [적용 순서와 측정 방법](AI-CONTEXT.md#다른-프로젝트에-적용하기)도 참고하세요.

[실행 구조](ARCHITECTURE.md) · [공책 이관과 복구](AI-MIGRATION.md) · [전환 검증 기록](AI-PROGRESS.md) · [탐색량 측정](AI-CONTEXT.md)
