namespace Desks;

internal static partial class NotebookPrompt
{
    private static void AgreementInstructions(List<string> parts, JObject joint)
    {
        if (joint.Text("targetId") is { Length: > 0 } target)
        {
            int turn = joint.Int("turn"), max = joint.Int("maxTurns");
            var versions = joint.Rows("versions").ToList();
            string author = ProviderLabel(versions.LastOrDefault().Text("provider"));
            parts.Add($"응답 {turn}/{max}턴 차례다. 대상은 {author} 좌석이 쓴 최신 판본이고 targetId에는 {target} 값을 그대로 쓴다.");
            parts.Add(joint.Flag("mustRevise") ? "이번 턴은 revise만 허용된다. 새 사용자 결정을 반영한 판본 전문을 제출한다." :
                "그대로 동의할 수 있으면 verdict=agree를 고르고 text에는 결론을 막지 않는 짧은 메모만 쓴다. 한 문장이라도 고쳐야 하면 verdict=revise를 고르고 text에 고친 판본 전문을 쓴다. 조건부 동의는 없다. 맞장구치기 위해 양보하지 않는다.");
            parts.Add("move는 keep(입장 유지), change(입장 변경), agree(상대 입장에 이견 없음), concede(내 입장을 거두고 상대를 따름. reason 필수), needsUser(사용자 결정)다. agreed·conceded로 닫힌 쟁점은 새 근거가 있을 때만 다시 연다. userDecided는 사용자의 결정이므로 판본에 반영하고 다시 다투지 않는다.");
            if (turn >= max) parts.Add("마지막 응답 턴이다. 사용자에게 넘길 쟁점 없이 수정하면 미합의로 끝난다.");
            parts.Add("판본 목록: " + string.Join(", ", versions.Select(v => $"v{v.Int("turn") + 1} {ProviderLabel(v.Text("provider"))}")));
        }
        else parts.Add("첫 판본 v1을 쓰는 차례다. 두 원안을 합쳐 바로 쓸 수 있는 설계 전문을 text에 쓴다. 원안 의견이 갈린 곳마다 issues에 어느 쪽을 택했는지와 이유를 남기고 move=change로 쓴다. 판본을 쓰면 그 판본에 동의한 것으로 본다.");
        parts.Add("issues에는 쟁점마다 id(원장의 기존 id를 그대로, 새 쟁점은 겹치지 않는 I번호), topic, position(내 입장), move, reason, evidence를 쓴다. evidence는 코드 경로, 사용자 요구 문장, 공책 답변처럼 확인한 근거만 넣는다. 제품 취향이나 정책처럼 근거로 정할 수 없는 쟁점은 move=needsUser로 표시하고 직접 정하지 않는다.");
        parts.Add("userDecided 쟁점은 모두 issues에서 빼고 사용자 결정을 판본 본문에 반영한다. Q:로 시작하는 일반 질문 답변도 같은 규칙을 따른다.");
        parts.Add("판본에 그대로 동의할 때 verdict=agree와 move=change를 함께 쓰지 않는다. 예를 들어 상대 입장 A를 받아들여 B를 거두면 move=concede, position=A로 쓰고 reason에 양보 이유를 적는다. 처음부터 A에 동의하면 move=agree, position=A로 쓴다.");
        parts.Add("쟁점 원장: " + Json(joint["ledger"]));
        if (joint.Flag("retryFeedback")) parts.Add("이 단계 직전 시도 기록:\n" + joint.Str("retryFeedback"));
    }

    private static void Joint(List<string> parts, JObject joint, Func<string, string?, string> instruction)
    {
        string stage = joint.Str("stage");
        switch (joint.Text("mode"))
        {
            case "blind":
                parts.Add("다른 답과 독립적으로 한 가지 제안만 쓴다. text 첫 줄에 제안을, 다음 줄에 고른 이유 한두 문장을 쓴다. 제목 표시, 목록 기호나 꾸밈은 쓰지 않는다. 전체 600자 이내로 쓰며 작성자, 모델 및 사용한 도구를 밝히지 않는다. 답을 쓰기 위해 전제가 필요하면 한 가지를 가정하고 제안한다. status는 completed로, 질문과 목표 목록은 빈 값으로 반환한다.");
                break;
            case "joint":
                parts.AddRange(Instructions.Child("directionPrompts").Strings(stage));
                parts.Add(Instructions.Str("directionLimits"));
                break;
            default:
                parts.Add(stage == "draft" ? "독립 설계 차례다. 요구사항, 제안 동작, 코드 변경 지점, 검증 방법, 가정을 담은 원안을 작성한다." :
                    "합의모드에서는 파일을 수정하지 않고 설계 문안만 다룬다.");
                break;
        }
        if (stage is "version" or "response") AgreementInstructions(parts, joint);
        string AnswerText(JArray rows) => Json(rows.Select<JToken, JToken>(answer =>
        {
            if (answer.StringValue() is string text) return instruction(text, null);
            var item = Obj(answer);
            item.Remove("referenceInputId");
            item["text"] = instruction(item.Str("text"), answer.Text("referenceInputId"));
            return item;
        }));
        if (joint.ArrayOf("clarifications").Count > 0) parts.Add("공통 조건에 대한 사용자 답변: " + AnswerText(joint.ArrayOf("clarifications")));
        if (joint.ArrayOf("answers").Count > 0) parts.Add("이 단계에 대한 사용자 답변: " + AnswerText(joint.ArrayOf("answers")));
        foreach (var source in joint.Rows("sources"))
        {
            string kind = source.Text("stage") switch
            {
                "draft" => "원안", "review" => "리뷰 · 대상 " + source.Str("targetId"), _ => "판본 v" + (source.Int("turn") + 1)
            };
            parts.Add("검토 자료 " + source.Str("id") + " · " + source.Str("provider") + " · " + kind);
            parts.Add(source.Flag("file") ? "전체 원문을 읽을 파일: " + source.Str("file") : source.Str("text"));
            if (source.Flag("answers") && source.Text("answers") != "[]")
                parts.Add("해당 단계의 질문과 답변: " + AnswerText((JArray)Parse(source.Str("answers"))));
        }
    }
}
