# 실행과 취소

[Store](../storage/backend/Store.cs)의 트랜잭션에서 실행 자격을 확정하고 [대기열](backend/RunScheduler.cs)이 [실행기](backend/Worker.cs)에 넘겨요. 자리를 확보한 시도와 실행 중인 모든 시도를 따로 추적해요. 이전 시도의 종료가 새 시도의 등록을 지우지 않아요.

[상태 판정](backend/ExecutionRules.cs)은 시도 자격·늦은 결과·점유 유지 사유를 확인해요. [예약](backend/Claim.cs)에서 같은 폴더의 실행 충돌을 확인하고 [중단](backend/Stop.cs)에서 활성 시도와 대기 작업을 구분해요. 종료가 불확실하거나 파일 반영 대조가 남아 있으면 `holdsLease`를 유지해요.

[구현 실행기](../build/backend/BuildRunner.cs)와 [Windows 자식 프로세스](backend/WindowsJob.cs)는 임시 프로젝트에서 검증해요. `npm run build:backend` 뒤 `node --test --test-name-pattern="서버 프로세스가 종료되면" test/build.test.mjs`로 부모와 자식의 종료도 검사할 수 있어요.

`npm run focus -- execution.dispatch` · [작업·검사](feature.json)
