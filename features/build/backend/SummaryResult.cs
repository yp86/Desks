namespace Desks;

internal static class SummaryResult
{
    public static JObject Validate(JObject value)
    {
        static bool Line(JToken? t) => !string.IsNullOrWhiteSpace(t.StringValue());
        if (!Line(value["title"]) || !Line(value["overview"]) || value["checks"] is not JArray checks ||
            value["remaining"] is not JArray remaining || !checks.Concat(remaining).All(Line) || Json(value).Length > 16_000)
            throw new DeskError("합의 요약을 읽을 수 없어요. 다시 생성해 주세요.");
        return Obj(new { title = value.Str("title").Trim(), overview = value.Str("overview").Trim(), checks, remaining });
    }
}
