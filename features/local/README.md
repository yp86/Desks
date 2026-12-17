# 로컬 MCP 연결

[MCP 실행 파일](../../desks-local.mjs)은 [TypeScript 클라이언트](client.ts)의 컴파일 결과를 열어요. [도구 입력](schema.ts)으로 인자를 확인한 뒤 실행 중인 C# 서버의 HTTP API를 사용해요. DB를 직접 열지 않아요.

열린 질문과 보류 지시의 처리를 확인하고 같은 요청 번호로 재시도해요. Desks 내부에서 실행한 Codex에는 운영 도구를 노출하지 않아요. [별도 세션 연결](../../docs/DEVELOPMENT.md#직접-시작한-codex에서-desks-사용)에서 등록과 검증 방법을 확인하세요.

`npm run focus -- local.scope` · [작업·검사](feature.json)
