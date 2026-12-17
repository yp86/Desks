# 확장 설치 상태

[설치 정보](backend/Inventory.cs)와 [조회](backend/Lookup.cs)는 CLI별 상태를 수집해요. [설정](backend/Settings.cs)은 공통 필요 목록과 환경별 조회 결과를 저장해요.

완전한 조회에서만 없는 항목을 미설치로 판정해요. [화면](extensions.ts)은 저장한 목록과 이번 조회의 성공·실패를 따로 표시해요.

`npm run focus -- extensions.inventory` · [작업·검사](feature.json)
