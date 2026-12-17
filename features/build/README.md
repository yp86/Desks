# 구현 합의와 원본 반영

[시작](backend/Start.cs)과 [사용자 결정](backend/Actions.cs)은 요청 번호·승인 시점·현재 판본을 확인해요. [실행기](backend/BuildRunner.cs)가 작성과 리뷰를 조율하고 [작업본](backend/BuildWorkspace.cs)에서 파일을 격리해요.

| 수정할 부분 | 경계 |
|---|---|
| 계획과 범위 | [계획](backend/PlanRules.cs)에서 필수 기준을 확인하고 [작성 범위](backend/SubmissionScope.cs)에서 제출한 판본과 허용 범위를 대조해요. |
| 검토와 재검증 | [검토 근거](backend/ReviewProofs.cs)와 [재검증](backend/RecheckJobs.cs)의 근거는 현재 시도와 판본에 속해야 해요. |
| 원본 쓰기 | [반영](backend/Publish.cs)은 쓰기 직전 판본과 결정, 직후 실제 파일을 대조해요. [편집 보호](../edits/README.md)에서 사용자가 지운 줄의 양쪽 경계도 확인해요. |
| 중단·재시작 | [쓰기 기록 복구](backend/IntentRecovery.cs)에서 이미 적용한 파일·외부 편집·판정 불가를 구분해요. 부분 반영이나 종료 미확인 시 점유를 유지해요. |
| 공책과 후속 작업 | [기록](backend/Records.cs)과 [후속 항목](backend/FollowUps.cs)은 현재 실행으로 이어진 이력만 읽어요. `buildDetail`은 공책 소유권도 확인해요. |

[화면](build-view.ts)의 [브라우저 검사](../../test/build.test.mjs)는 임시 작업본을 쓰고 외부 명령을 거부해요. Windows에서 사용자 삭제 경계를 확인하려면 `npm run build:backend` 뒤 `node --test --test-name-pattern "^삭제된 사용자 줄의 병합 경계" test/build.test.mjs`를 실행해요. [실제 Codex 샌드박스 검사](../../docs/DEVELOPMENT.md#실제-cli와-선택-검증)

`npm run focus -- build.publish` · [작업·검사](feature.json)
