# SQLite 이관과 복구

[Store](backend/Store.cs)가 연결과 트랜잭션을 소유해요. 새 DB는 [공책](backend/Notebook.sql)과 [구현](backend/Build.sql) 정의를 쓰고, 기존 DB는 [Migration](backend/Migration.cs) 순서로 변환해요. [이전 버전의 합성 데이터](fixtures/legacy-v6.sql)를 불러와 행·외래 키·두 번째 실행 결과를 검증해요.

[시작 순서](../protocol/backend/Server.cs)는 백그라운드 작업 정리, 중단된 실행·발행·병합 복구 후에 대기열을 열어요. [Recovery](backend/Recovery.cs)는 불확실한 쓰기를 반복하지 않아요. DB를 읽지 않는 판정은 [StorageRules](backend/StorageRules.cs)에 있어요.

DB 연결이 열린 동안에는 SQLite 파일 하나만 복사하지 마세요. [이관 검사](../../test/taskdesk.test.mjs)는 읽기 전용 원본에서 SQLite 백업을 만든 뒤 복사본만 변환해요. [브라우저 검사](../../test/browser-legacy.test.mjs)는 실제 서버에서 이전 첨부, 저장된 변경 전후와 재실행 뒤 설계 기록을 열어요.

`npm run focus -- storage.migrate` · [작업·검사](feature.json)
