# 작업 방식 분석

[분석](backend/Analysis.cs)은 결과 해석과 인용 대조를, [기록](backend/PatternLedger.cs)은 공책의 기준 시점과 판본을 다뤄요. 사용자가 직접 입력한 문장과 앱이 채운 안내를 구별해요.

[실행](backend/PatternJobs.cs)에서 프로젝트별 점유를 확인하고 [임시 자료](backend/PatternFiles.cs)를 정리해요. 재시작 시 [중단 처리](../storage/backend/Background.cs)와 [프롬프트 적용](../notebook/backend/Prompt.cs)을 확인하세요. [화면](pattern-view.ts)은 보던 판본이 바뀌면 충돌을 알리고 최신 상태를 읽어요.

`npm run focus -- patterns.evidence` · [작업·검사](feature.json)
