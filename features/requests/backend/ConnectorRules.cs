using System.Globalization;

namespace Desks;

internal sealed record RequestConnector(string ConnectionId, bool RequiresComment, bool CanDownload,
    Func<string, JObject?, Task<JObject>> Invoke);

internal static class ConnectorRules
{
    private static readonly Dictionary<string, string> Remote = new()
    {
        ["auth_required"] = "연결을 확인해 주세요.",
        ["auth_expired"] = "연결이 만료됐어요.",
        ["auth_revoked"] = "연결이 철회됐어요.",
        ["forbidden"] = "원본을 볼 권한이 없어요.",
        ["not_found"] = "원본을 찾을 수 없어요.",
        ["invalid_selection"] = "선택한 접수 위치나 상태 옵션을 확인해 주세요.",
        ["stale_version"] = "원본이 변경됐어요.",
        ["publish_key_conflict"] = "기존 발행 기록을 확인해 주세요.",
        ["rejected"] = "원본에서 입력을 거절했어요.",
        ["temporary_failure"] = "외부 요청을 조회하거나 처리할 수 없어요.",
        ["outcome_unknown"] = "원본 반영 여부를 확인해 주세요.",
        ["attachment_size_changed"] = "첨부 목록의 크기와 내려받은 파일의 크기가 달라요.",
    };

    private static readonly Dictionary<string, string> Local = new()
    {
        ["unconfigured"] = "요청 연결 미설정",
        ["connection_unavailable"] = "저장된 연결을 사용할 수 없어요.",
        ["selection_changed"] = "요청 설정이나 목록이 변경됐어요. 다시 확인해 주세요.",
        ["awaiting_comment"] = "원본에 댓글이 달리면 접수할 수 있어요.",
        ["invalid_poll_interval"] = "폴링 주기는 1~3,600 사이의 정수 초로 입력해 주세요.",
        ["publication_busy"] = "이 원본의 발행이 진행 중이에요.",
        ["confirmation_changed"] = "같은 확인 번호의 발행 내용이 달라요.",
        ["reason_required"] = "거절 사유를 입력해 주세요.",
        ["comment_required"] = "원본에 남길 댓글을 입력해 주세요.",
        ["blocked_option_missing"] = "연결된 서비스에서 ‘막힘’ 상태를 하나 찾지 못했어요. 접수 위치의 상태 옵션을 확인해 주세요.",
        ["done_option_missing"] = "연결된 서비스에서 ‘완료’ 상태를 하나 찾지 못했어요. 접수 위치의 상태 옵션을 확인해 주세요.",
        ["progress_option_missing"] = "연결된 서비스에서 ‘진행 중’ 상태를 하나 찾지 못했어요. 접수 위치의 상태 옵션을 확인해 주세요.",
    };

    internal static DeskError Error(string code) =>
        new(Remote.GetValueOrDefault(code) ?? Local.GetValueOrDefault(code) ?? Remote["temporary_failure"], code);

    internal static bool Known(string? code) => code != null && (Remote.ContainsKey(code) || Local.ContainsKey(code));
    internal static bool IsId(string? id) => !string.IsNullOrWhiteSpace(id) && !id.Contains('\0');
    internal static string Id(JToken? obj, string key) => IsId(obj.Text(key)) ? obj.Str(key) : throw Error("invalid_selection");

    internal static T Project<T>(JObject result, Func<JToken?, T> parse, string fallback)
    {
        if (result["ok"]?.Type == JTokenType.Boolean && !result.Flag("ok") &&
            result.Text("code") is string code && Remote.ContainsKey(code)) throw Error(code);
        if (!Equal(result["ok"], true)) throw Error(fallback);
        try { return parse(result["value"]); }
        catch (Exception) { throw Error(fallback); }
    }

    internal static void Valid(bool condition)
    {
        if (!condition) throw new InvalidDataException("Invalid connector response");
    }

    internal static IEnumerable<JObject> Objects(JToken? value)
    {
        if (value is not JArray array) throw new InvalidDataException();
        foreach (var item in array) yield return item as JObject ?? throw new InvalidDataException();
    }

    private static JArray Distinct(IEnumerable<JObject> items, Func<JObject, string> key)
    {
        var seen = new HashSet<string>();
        var rows = new JArray();
        foreach (var item in items)
        {
            Valid(seen.Add(key(item)));
            rows.Add(item);
        }
        return rows;
    }

    private static JObject Option(JObject row)
    {
        Valid(IsId(row.Text("id")) && row.Text("label") != null);
        return row.Pick("id", "label");
    }

    public static JArray Inboxes(JToken? value) =>
        Distinct(Objects(value?["inboxes"]).Select(row =>
        {
            Valid(IsId(row.Text("scopeId")) && IsId(row.Text("inboxId")) && row.Text("label") != null);
            var statusFields = Distinct(Objects(row["statusFields"]).Select(field =>
            {
                Valid(field["writable"]?.Type == JTokenType.Boolean);
                var options = Distinct(Objects(field["options"]).Select(Option), o => o.Str("id"));
                return Option(field).Assign(new { writable = field["writable"], options });
            }), f => f.Str("id"));
            return row.Pick("scopeId", "inboxId", "label").Assign(new { statusFields });
        }), row => Json(new[] { row["scopeId"], row["inboxId"] }));

    public static JObject Summary(JToken? row, string scopeId)
    {
        string url = row.Str("url");
        var source = row.Child("source");
        Valid(source.Text("scopeId") == scopeId && IsId(source.Text("requestId")) && row.Text("title") != null &&
            (url.StartsWith("https://", StringComparison.OrdinalIgnoreCase) || url.StartsWith("http://", StringComparison.OrdinalIgnoreCase)) &&
            Uri.TryCreate(url, UriKind.Absolute, out var address) && !string.IsNullOrEmpty(address.Host));
        var status = row!["status"]?.Type == JTokenType.Null ? null : Option(row.Child("status") ?? throw new InvalidDataException());
        return Obj(new { source = source!.Pick("scopeId", "requestId"), title = row["title"], url, status });
    }

    public static JObject Detail(JToken? row, JObject source)
    {
        var clean = Summary(row, source.Str("scopeId"));
        Valid(clean.Child("source").Text("requestId") == source.Text("requestId") &&
            IsId(row.Text("version")) && row.Text("body") != null);
        var replies = new JArray();
        foreach (var reply in Objects(row!["replies"]))
        {
            Valid(reply.Text("body") != null);
            var item = reply.Pick("body");
            var files = new JArray();
            if (!reply["attachments"].Missing())
                foreach (var file in Objects(reply["attachments"]))
                {
                    Valid(IsId(file.Text("id")) && file.Text("name") != null &&
                        file.Long("size", long.MaxValue) is >= -9007199254740991 and <= 9007199254740991);
                    files.Add(file.Pick("id", "name", "size"));
                }
            if (files.Count > 0) item["attachments"] = files;
            replies.Add(item);
        }
        return clean.Assign(new { body = row["body"], version = row["version"], replies });
    }

    internal static string TaskName(string title)
    {
        string name = title.Trim();
        if (name.Length == 0) return "외부 요청";
        if (name.Length <= 160) return name;
        var parts = StringInfo.GetTextElementEnumerator(name);
        int end = 0;
        while (parts.MoveNext())
        {
            int next = parts.ElementIndex + parts.GetTextElement().Length;
            if (next > 159) break;
            end = next;
        }
        return name[..end] + "…";
    }
}
