# 여러 단계 작업 흐름

[작업 흐름](backend/TaskFlows.cs)은 이전 두 좌석 설정과 최대 다섯 단계를 읽어요. 첫 입력의 기록 ID·첨부·리뷰 대상 판본을 유지하고 다음 실행을 같은 트랜잭션에서 예약해요.

[재개 판정](backend/FlowRules.cs)과 [실행 재개](backend/Resume.cs)는 실패한 단계를 다시 할지 다음 단계로 갈지 구분해요. [흐름 편집과 확인 창](../screen/flow-controls.ts)에서 확인한 보류 지시, 소유자, 실행 ID를 재검증하고 종료 미확인 중에는 점유를 유지해요.

`npm run focus -- flow.steps` · [작업·검사](feature.json)
