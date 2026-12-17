# 저장된 변경본

[수집](backend/Changes.cs)의 `Begin`에서 실행 전 커밋과 한도 내 미커밋 본문을 고정해요. `End`가 실행 후 파일을 비교해요. 실행 중 HEAD가 바뀌어도 기준을 옮기지 않아요. 직접 프로젝트 리뷰는 [Review](backend/Review.cs)도 확인하세요.

- [GitBaseline](backend/GitBaseline.cs)은 첫 조회에서 `git cat-file --batch-command -Z`를 시작해 한 번의 수집 안에서 재사용해요. 조회가 실패하면 그 파일부터 개별 조회로 돌아가요. 누락·본문 생략·빈 파일을 구분해요.
- 본문 비교는 파일당 1 MiB, 저장 패치는 파일당 128 KiB, 합계 1 MiB, 최대 100개예요. 경로는 1,000개까지 기록해요. 비공개 파일과 링크 처리는 [파일 접근](../files/README.md)을 확인하세요.
- [결과 표시](view.ts)는 `/api/entry`의 `artifacts.files[]`에서 `{path,diff}`와 과거의 `{path,before,after}`를 읽어요. 빈 문자열과 `null`을 구분하고 사용자 본문은 이스케이프해요.

[임시 Git 검사](backend.test.mjs)와 `npm run bench:snapshots`로 개별 조회와 일괄 조회 결과·호출 수를 비교해요.

`npm run focus -- snapshot.view` · [작업·검사](feature.json)
