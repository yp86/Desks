# HTTP 요청·응답과 알림

[Program](backend/Program.cs)이 C# 서버를 시작해요. [Handler](backend/Handler.cs)가 공통 헤더와 오류를 처리하고 [조회](backend/Routes.cs)와 [명령](backend/Commands.cs)으로 나눠요. 복구가 끝나야 주소를 공개해요. [입력](backend/RequestRules.cs)은 출처와 요청 형식을 확인해요.

- `GET /api/health`와 `GET /api/state`는 값을 직접 반환해요. POST 명령은 `{result}`, 오류는 `{error,code?}`를 반환해요. `buildRecheck`는 접수 시 202를 보내고 `upload`는 이진 본문을 받아요. [응답 타입](../protocol/api.ts) · [명령 본문](../protocol/commands.ts)
- [SSE](backend/Events.cs)는 [변경 수신](../screen/updates.ts)과 함께 확인해요.
- [공개 자산](backend/assets.json)은 브라우저가 읽는 파일만 나열해요. 이전 주소는 [별칭](backend/asset-aliases.json)에서 정식 모듈 주소로 안내해요. [미리보기](backend/DocumentPreview.cs)는 별도의 문서 표시 정책을 사용해요.

`npm run focus -- api.origin` · [작업·검사](feature.json)
