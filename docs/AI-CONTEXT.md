# AI가 수정할 때 읽는 범위

작업을 알고 있으면 `npm run focus -- screen.send`처럼 바로 조회해요. 위치가 불분명하면 `npm run inspect`에서 기능과 작업 이름을 고르세요. 정확한 위치를 알고 있다면 해당 코드 주변만 읽어도 돼요. [탐색 순서와 사례](AI-ARCHITECTURE.md)

## 토큰 측정

2026-12-14 전환 당시 23개 기능·86개 작업의 첫 발췌는 **중앙값 715토큰**(309~1,528)이었어요. 아래 표는 같은 판본에서 읽는 범위를 다르게 한 결과예요.

- **전체**는 해당 작업의 안내, 구현과 예제 파일 전문, 호출 한 줄을 합한 값이에요.
- **focus**는 구현·예제·호출부·검사 명령을 발췌한 값이에요. C#은 Roslyn 분석 결과를 사용했어요.
- `js-tiktoken@1.0.21`의 `o200k_base`로 LF 기준 본문만 셌어요. 전체 실행 비용과 수정 성공률은 측정 범위 밖이에요.

| 작업 | 현재 구현 | 구현 크기 | 전체 | focus | 감소율 |
|---|---|---:|---:|---:|---:|
| `edits.protect` | [EditProtection.cs](../features/edits/backend/EditProtection.cs) | 374 | 809 | 581 | 28.2% |
| `snapshot.view` | [view.ts](../features/snapshot/view.ts) | 505 | 1,244 | 592 | 52.4% |
| `files.path` | [FileNames.cs](../features/files/backend/FileNames.cs) | 564 | 952 | 692 | 27.3% |
| `execution.lease` | [ExecutionRules.cs](../features/execution/backend/ExecutionRules.cs) | 372 | 696 | 519 | 25.4% |
| `storage.publication` | [StorageRules.cs](../features/storage/backend/StorageRules.cs) | 330 | 1,767 | 516 | 70.8% |
| `api.origin` | [RequestRules.cs](../features/api/backend/RequestRules.cs) | 102 | 1,495 | 382 | 74.4% |
| `screen.request` | [client.ts](../features/screen/client.ts) | 420 | 3,928 | 943 | 76.0% |
| `screen.send` | [send-plan.ts](../features/screen/send-plan.ts) | 1,197 | 4,701 | 682 | 85.5% |
| `protocol.command` | [commands.ts](../features/protocol/commands.ts) | 1,747 | 2,846 | 734 | 74.2% |

### 다시 측정하기

[개발 환경](DEVELOPMENT.md)을 준비하고 저장소 루트의 PowerShell에서 실행해요. [측정 코드](../tools/measure-context.mjs)가 기능 목록·AGENTS.md·작업별 발췌량을 계산해요.

```powershell
$measure = Join-Path ([IO.Path]::GetTempPath()) ("desks-measure-" + [Guid]::NewGuid().ToString("N"))
npm install --prefix $measure --no-save --package-lock=false --ignore-scripts js-tiktoken@1.0.21
$env:DESKS_TOKENIZER = (Resolve-Path (Join-Path $measure 'node_modules/js-tiktoken')).Path
$report = node tools/measure-context.mjs | ConvertFrom-Json
$report | Select-Object count,min,median,max,list,instructions
$report.tasks | Format-Table key,file,implementation,full,focus
```

## 구조 분리 때의 정확도와 실패 실험

`271bde9` 기준 판정 13종의 입력 76건을 대조했어요. 임시 사본에서 삭제 경계·점유·중복 발행 등 판정별 결함을 하나씩 넣었을 때 13종 모두 해당 검사에서 실패했고 복원 뒤 통과했어요. 외부 호출은 대역을 사용했어요. [사례와 대조 방법](AI-MIGRATION.md#호환성을-확인하는-방법)

## 다른 프로젝트에 적용하기

새 저장소에는 [AI와 함께 개발하는 프로젝트 설계 원칙](AI-DESIGN-PRINCIPLES.md) 한 파일을 복사해 사용할 수 있어요. 작업 안내 예시와 에이전트 지침, 인계 양식이 들어 있어요.

1. 자주 바꾸는 작업부터 구현·예제·대표 호출문과 놓치기 쉬운 조건을 연결해요.
2. 판정은 같은 입력으로 다시 검사할 수 있게 하고, 실행·파일 반영·발행은 담당 코드를 한 곳에 둬요.
3. 같은 시작 코드·모델·도구로 안내 방식만 바꿔 비교해요. 첫 수정까지 읽은 양, 첫 검사 통과 여부, 재수정 횟수와 전체 토큰을 각각 기록해요.
