# 파일 검색과 읽기

[FileNames](backend/FileNames.cs)의 이름 유효성과 비공개 판정은 독립적이에요. [경로 사례](paths.json)와 [실제 파일 검사](native.test.mjs)를 함께 보세요.

| 경계 | 확인할 점 |
|---|---|
| [추천](backend/References.cs) | 루트 안에서 입력한 폴더를 우선하고 결과를 루트별로 교대해요. 최대 20개이며 다음 후보가 있을 때만 `truncated`를 켜요. 취소하면 탐색을 멈춰요. |
| [참고 읽기](backend/References.cs) | 저장 당시 등록된 루트와 [열린 파일의 식별 정보](backend/FileIdentity.cs)를 대조해요. 일반 읽기 8 MiB, 검색 파일 1 MiB 한도예요. 빈 문자열은 본문이고 디코딩 실패는 `null`이에요. |
| [구현 파일](backend/Archive.cs) | 단일 하드 링크의 일반 파일만 보관해요. 비공개 파일은 키가 있을 때 지문만 계산하고 공개 본문은 1 MiB까지 저장해요. |

[참고 도구](../notebook/backend/ReferenceTools.cs)는 페이지와 검색 총량을, [작업본 수집](../build/backend/WorkspaceFiles.cs)은 Git 목록과 파일 상태를 확인해요. 참고 읽기와 구현용 보관의 링크 허용 범위가 달라요.

`npm run focus -- files.path` · [작업·검사](feature.json)
