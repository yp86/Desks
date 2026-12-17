# 공책 입력과 응답

[이력](backend/NotebookHistory.cs)과 [프롬프트](backend/Prompt.cs)는 저장된 차례의 범위와 세션 커서를 적용해요. [참조](backend/References.cs)는 전송 시점에 원문을 고정하고 독립 리뷰는 선택한 판본만 전달해요. 세션을 복구할 수 없을 때 전체 입력을 다시 만들어요.

[결과 검증](backend/Answers.cs)과 [화면 렌더링](response.ts)을 함께 확인하세요. [CLI 호출](../providers/backend/ProviderRunner.cs)이 첨부·참조와 프롬프트를 결합해요. [첨부](backend/Attachments.cs)는 소유 공책과 용량을 확인하고, 공책 본문에서 참조한 이미지는 임시 첨부 정리 대상에서 제외해요.

일반 구현 요청에는 사용자 지시와 프로젝트 규칙에 맞춰 관련 문서도 함께 갱신하도록 안내해요. 새 세션과 재개 세션에 똑같이 적용해요. 대화·설계·일반 리뷰에서는 파일을 수정하지 않아요.

[목표 공책](backend/Goals.cs)의 연결, [삭제](backend/DeleteDesk.cs), [검색](backend/NotebookSearch.cs), [내보내기](backend/Export.cs)는 오래된 기록과 새 기록을 모두 읽어요.

`npm run focus -- notebook.prompt` · [작업·검사](feature.json)
