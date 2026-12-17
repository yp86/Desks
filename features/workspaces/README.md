# 저장소와 워크트리 병합

[등록](backend/Repositories.cs) 후 [병합](backend/WorktreeMerges.cs) 시 실제 저장소를 다시 확인해요. [등록 기록](backend/Registry.cs)은 등록 번호를 재사용할 때 경로·별명·타입을 대조하고 이전 공책이 쓰는 별명을 보존해요.

[명령 템플릿](backend/MergeTemplate.cs)과 [검증 사본](backend/CheckCopy.cs)에서 인수와 고정 커밋을 확인해요. [Git 변경](backend/MergeGit.cs), [검증 결과](backend/MergeVerification.cs), [화면](worktree-merge.ts)을 함께 검토하세요.

[병합 기록](backend/MergeLedger.cs)은 두 폴더의 점유와 충돌 보조 공책으로의 이전을 트랜잭션으로 처리해요. Git을 기다리는 동안 트랜잭션을 열어 두지 않아요. [복구](backend/MergeRecovery.cs)는 프로세스 종료 확인 뒤에만 점유를 풀고, 충돌이 외부에서 끝난 경우와 인덱스를 읽지 못하는 경우를 구별해요.

`npm run focus -- workspaces.checks` · [작업·검사](feature.json)
