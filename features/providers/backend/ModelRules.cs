using System.Text.RegularExpressions;

namespace Desks;

internal static class ModelRules
{
    public static readonly string[] Main = ["chat", "design", "review", "implement"];
    public static readonly string[] Kinds = [.. Main, "auto", "buildSummary", "mergeChecks"];
    public static readonly string[] CodexEfforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
    public static readonly string[] ClaudeEfforts = ["low", "medium", "high", "xhigh", "max", "ultracode"];
    public static string Role(string purpose, string? chat = null) =>
        purpose switch { "chat" => chat ?? "design", "projectReview" => "review", _ => purpose };

    public static JObject StageSeat(JObject seat, string kind)
    {
        var result = Obj(seat);
        var setting = result.Child("modelSettings").Child(kind);
        if (setting != null) result.Assign(setting);
        result.Remove("modelSettings");
        return result.Assign(new { modelKind = kind, useCliModelDefault = setting.Text("model") == "" });
    }

    public static JObject Validate(JObject data, JObject? probe, bool useRecommended = false)
    {
        string provider = data.Str("provider");
        if (!Provider(provider)) throw new DeskError("등록된 AI 좌석을 선택해 주세요.");
        if ((data.ContainsKey("model") && data.Text("model") == null) || (data.ContainsKey("effort") && data.Text("effort") == null))
            throw new DeskError("모델과 추론 강도를 확인해 주세요.");
        string model = data.Str("model").Trim(), effort = data.Str("effort").Trim();
        if (model != "" && !Regex.IsMatch(model, "^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$")) throw new DeskError("지원하는 모델 이름을 입력해 주세요.");
        if (effort != "")
        {
            if (!Regex.IsMatch(effort, "^[a-z][a-z0-9-]{0,31}$")) throw new DeskError("추론 강도 이름을 확인해 주세요.");
            if (!(provider == "codex" ? CodexEfforts : ClaudeEfforts).Contains(effort)) throw new DeskError("해당 AI의 추론 강도를 선택해 주세요.");
            string? selected = model != "" ? model : useRecommended ? probe.Text("defaultModel") : null;
            if (selected != null && probe.Child("modelEfforts")?[selected] is JArray levels && !levels.Any(e => e.StringValue() == effort))
                throw new DeskError("이 모델에서 지원하는 추론 강도를 선택해 주세요.");
        }
        return Obj(new { model, effort });
    }

    public static void RequireFast(JObject? probe, JObject seat, string language, string? collaboration = null)
    {
        if (!seat.Flag("fast")) return;
        string? selected = seat.Flag("model") ? seat.Text("model") : seat.Flag("useCliModelDefault") ? "" : probe.Text("defaultModel");
        if (probe.Flag("available") && probe.ArrayOf("fastModels").Any(m => m.StringValue() == selected)) return;
        string T(string message) => Messages.Format(language, message);
        string? kind = seat.Text("modelKind");
        if (kind == null) throw new DeskError(T("이 모델에서 Fast 지원을 확인할 수 없어요. AI 좌석에서 모델이나 속도를 변경해 주세요."));
        string? work = kind switch { "chat" => "대화", "design" => "설계", "review" => "리뷰", "implement" => "구현", _ => null };
        string? label = seat.Text("provider") switch { "codex" => "Codex", "claude" => "Claude", _ => null };
        var target = string.Join(" · ", new[] { label, work == null ? null : T(work),
            string.IsNullOrEmpty(selected) ? T("도구 기본값") : selected }.Where(s => s != null));
        string advice = collaboration switch
        {
            "running" => "협업에 저장된 설정이에요. 모델이나 속도를 바꾸려면 새 협업을 시작해 주세요.",
            "start" => "AI 좌석의 모델이나 속도를 변경한 뒤 진행해 주세요.",
            _ => "AI 좌석에서 모델이나 속도를 변경해 주세요."
        };
        throw new DeskError(Messages.Format(language, "Fast 지원을 확인할 수 없어요 · {target}", new { target }) + " " + T(advice));
    }
}
