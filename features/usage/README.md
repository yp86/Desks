# CLI 사용량과 비용

[이벤트](backend/UsageEvents.cs)와 [호출 집계](backend/InvocationUsage.cs)에서 CLI별 보고값을 한 호출로 정규화하고 [장부](backend/UsageLedger.cs)에서 실행과 연결해요.

[비용](backend/Costs.cs), [주간 사용량](backend/Weekly.cs), [상세 활동](activity-view.ts)의 범위를 구분해요. 취소·재개·누락된 값이 기존 사용량에 미치는 영향도 확인하세요.

`npm run focus -- usage.record` · [작업·검사](feature.json)
