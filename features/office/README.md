# 사무실·좌석과 미리보기

[배치](layout.ts)는 좌석 위치와 크기를 계산하고 [좌석 표시](seat-view.ts)는 공책·캐릭터·조정 상태를 반영해요. [동작 선택](seat-motion.ts), [좌표 보정](seat-corrections.ts), [편집 화면](redraw.ts)을 함께 확인하세요.

일부 미리보기는 HTML을 직접 열어 사용해요. 일반 스크립트의 로딩 방식과 정적 자산 경로를 유지하고 [브라우저 테스트](../../test/browser.test.mjs)로 확인하세요.

`npm run focus -- office.layout` · [작업·검사](feature.json)
