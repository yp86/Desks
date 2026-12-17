# 화면 갱신과 응답 처리

[화면 조립](app.ts)은 [현재 공책 상태](session.ts)와 기능별 뷰를 연결해요. 새 모듈은 TypeScript로 작성하고 `npm run build:ts`를 실행해요. 브라우저가 불러올 출력만 [자산 목록](../api/backend/assets.json)에 등록해요.

| 수정할 동작 | 시작할 파일 |
|---|---|
| HTTP 응답·재연결 | [명령](client.ts) · [늦은 응답과 색인](state.ts) · [변경 수신](updates.ts) |
| 알림과 포커스 | [알림 판정](notice-policy.ts) · [창별 알림](notices.ts) · [읽던 위치](reading.ts) |
| 공책 입력 | [입력·첨부](message-input.ts) · [전송과 재시도](send-plan.ts) · [초안](composer-draft.ts) · [흐름 편집](flow-controls.ts) |
| 설정과 결정 | [프로젝트](project-dialogs.ts) · [설계](design-dialogs.ts) · [결정 항목](decision-steps.ts) · [모델](../providers/model-settings.ts) |

`refresh(true)`는 같은 공책에 새 알림이 앞지르면 최신 응답까지 기다려요. 다른 공책으로 옮기면 이전 응답과 오류를 무시해요. 전송 중 새로고침하면 새 수신자를 정하기 전에 원래 요청 ID와 본문을 확인해요. 파일만 보냈을 때는 언어가 바뀌어도 처음 보낸 자동 문구를 사용해요. 초안이나 첨부가 바뀌었으면 다시 확인해야 보내요. [브라우저 검사 예시](../../docs/DEVELOPMENT.md#브라우저-자동화)

`npm run focus -- screen.request` · [작업·검사](feature.json)
