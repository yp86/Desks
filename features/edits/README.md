# 줄 비교와 사용자 편집 보호

서버는 [LineDiff](backend/LineDiff.cs)에서 편집 목록을 만들고 [EditProtection](backend/EditProtection.cs)에서 사용자 변경 보존 여부를 판정해요. [TS 비교](diff.ts)와 [보호 판정](protect.ts)은 독립적으로 계산한 결과를 [C#과 대조](native.test.mjs)할 때 사용해요.

| C# / TypeScript | 지킬 조건 |
|---|---|
| `Unified` / `unifiedDiff` | 줄바꿈을 구분해요. 중간 영역이 비교 한도를 넘으면 `null`, 변경이 없으면 빈 문자열이에요. |
| `Ranges` / `changedRanges` | 원본의 `[start,end)`와 결과의 `[next,next+inserted)`를 0부터 세요. 서로 붙은 편집을 합쳐요. |
| `Preserves` / `preservesExternalLines` | 사용자 수정 전과 직후, 최신 원본, 제안 순서예요. 사용자가 지운 줄의 양쪽 경계를 보호하고 침범하면 반영을 보류해요. |

Myers 편집 거리가 1,000을 넘으면 중간 영역 전체를 교체해요. 실제 반영은 [단독 쓰기](backend/ExclusiveApply.cs)와 [적용 전후 확인](../build/backend/Publish.cs)에서 다뤄요.

[네 판본 사례](scenarios.json)와 [고정 시드 검사](edits.test.mjs)는 이전 동작과 함께 확인해요.

`npm run focus -- edits.protect` · [작업·검사](feature.json)
