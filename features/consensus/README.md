# 방향 비교와 설계 합의

[설계 시작](backend/Design.cs)·[차례](backend/Turns.cs)·[결정](backend/Decisions.cs)에서 판본과 합의 기록을 보존해요. 확정한 [쟁점](backend/Issues.cs)은 다음 판본에 전달하고 수정한 판본은 상대가 다시 확인해요. [리뷰 자료](backend/ReviewMaterials.cs)는 전송 시점에 고정해요.

[익명 비교](backend/Blind.cs)와 [카드](backend/Cards.cs), [선택 화면](blind-view.ts)에서 선택 전 작성자·원문 오류·사용량을 숨겨요. 취소한 비교에서는 답안을 숨기고 사용량만 공개해요.

`npm run focus -- consensus.blind` · [작업·검사](feature.json)
