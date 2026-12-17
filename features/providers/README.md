# CLI 탐색과 호출

[탐색](backend/Discovery.cs)·[설치 위치](backend/Installed.cs)·[업데이트](backend/Updates.cs)와 [한 번의 실행](backend/ProviderRunner.cs)을 구분해요. npm으로 설치한 CLI는 해당 설치본의 Node.js가 필요할 수 있어요.

`--no-providers` 서버와 기본 검사 프로세스는 설치된 CLI를 탐색하지 않아요. 구현이나 병합의 검증 명령이 간접 호출하더라도 같은 제한을 적용해요. 실제 샌드박스 검사는 [개발 가이드](../../docs/DEVELOPMENT.md#실제-cli와-선택-검증)를 확인하세요.

[Codex 차례](backend/CodexTurn.cs)와 [이벤트](backend/CodexEvents.cs), [Claude 입력](backend/ClaudeInput.cs)과 [출력 스트림](backend/ProviderStream.cs)에서 활동·사용량·세션·최종 답변을 구분해요. 세션을 잃으면 작업에 착수하기 전 한 번만 새 세션으로 시도해요. Windows 프로세스 수명은 [WindowsJob](../execution/backend/WindowsJob.cs)에서 확인하세요.

[모델 규칙](backend/ModelRules.cs)과 [좌석 설정](backend/SeatSettings.cs)은 [설정 화면](model-settings.ts)과 함께 검증해요. 역할이 달라지면 시작할 때 저장한 설정에서 새 역할에 맞는 값을 사용해요.

`npm run focus -- providers.models` · [작업·검사](feature.json)
