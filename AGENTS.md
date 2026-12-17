# Desks

- `git status -sb` → `npm run inspect` → `npm run focus -- files.path`로 구현·예제·호출문을 봐요.
- `npm run impact`로 정적 참조를 찾고 계약 양쪽도 검색해요. TS는 `npm run build:ts`로 출력도 갱신해요.
- [검사](docs/DEVELOPMENT.md#테스트)는 관련 파일·테스트명으로 한정하고 화면 변경은 브라우저 사례도 확인해요. `npm run verify -- changed`와 `npm run verify:browser -- changed`는 범위를 먼저 확인해요. 전체 검사는 요청 시에만 실행해요.
- 임시 프로젝트·DB에서 편집 보호, 종료 미확인 시 점유 유지, 중복 실행 방지를 검증하세요.

[코드 탐색](docs/AI-ARCHITECTURE.md) · [실행·저장](docs/ARCHITECTURE.md)
