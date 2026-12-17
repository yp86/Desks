# HTTP 계약과 로컬 연결

[서버](backend/Server.cs)와 [클라이언트](version.ts)는 기본 포트 `43817`과 프로토콜 버전을 공유해요. [Loopback](backend/Loopback.cs)은 `127.0.0.1`만 사용해요. 포트 0을 지정할 때만 자동 배정을 다시 시도해요. [기동 검사](../api/native.test.mjs)에서 실행 중인 서버의 프로토콜을 실제 클라이언트와 대조해요.

[명령별 본문](commands.ts)과 [응답·조회](api.ts)는 웹 화면과 로컬 MCP가 읽어요. `npm run focus -- protocol.command`에서 잘못된 호출의 컴파일 검사를 볼 수 있어요. [HTTP 처리기](../api/README.md)에서 명령·조회 이름을 바꾸면 `npm run check:architecture`로 양쪽을 대조하세요.

[공통 입력 검사](backend/Validation.cs)는 본문과 식별자의 앞 공백을 다르게 다뤄요. [공책](notebook.ts)과 [상태](state.ts)의 선택 필드와 `null`은 이전 데이터도 읽을 수 있어야 해요.

`npm run focus -- protocol.listen` · [작업·검사](feature.json)
