# 외부 요청과 발행

[원본 범위와 필드](backend/ConnectorRules.cs), [접수](backend/Intake.cs), [폴링](backend/Polling.cs), [화면](external-requests.ts)을 확인해요. 상태가 비어 있으면 접수 상태와 댓글을 자동 발행해요. [거절·완료](backend/Close.cs)는 상태 성공과 댓글 전달을 따로 확인해요. [기록](backend/Ledger.cs)은 Store가 소유한 연결을 사용해요.

[발행 판정](backend/Publication.cs)과 [실제 전송](backend/Publish.cs)은 확인 번호와 원본이 같으면 저장한 키를 복원해요. 응답이 끊겼거나 재시작 뒤 권한을 잃었을 때 새 발행을 만들지 않아요. `storage.publication`에서 복구 경로도 확인하세요. 연결을 제공하지 않는 배포본은 외부 서비스 없이 시작할 수 있어요.

`npm run focus -- requests.intake` · [작업·검사](feature.json)
