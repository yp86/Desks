namespace Desks;

internal static class SourceMaterial
{
    public const string ReplyStyle = "Follow the user’s language request or the language of the notebook conversation. Keep a friendly, respectful tone.";
    public const string Decision = "결정이 꼭 필요하면 그 결정에 의존하는 변경을 하기 전에 status=decision으로 종료한다. text에는 진행 상황과 이유를 쓴다. 질문이 하나면 question에 질문을, options에 선택지를 쓰고 questions는 빈 배열로 둔다. 서로 독립인 결정이 여러 개면 questions 배열에 질문마다 {question,options}를 답할 순서대로 담고 최상위 question은 빈 문자열, options는 빈 배열로 둔다. 앞선 답에 따라 달라지는 질문은 그 답을 받은 뒤 묻는다. 각 질문에서 직접 답변할 수 있으며 자유 입력만 필요한 질문의 options는 빈 배열이다. 추천안을 자동 확정하지 않는다. 완료 시 status=completed, text에 결과와 검증 근거를 쓰고 question은 빈 문자열, options와 questions는 빈 배열로 둔다.";

    public static string Folders(List<JObject> folders) => folders.Count == 0
        ? "현재 등록된 프로젝트 참고 폴더가 없다. 이전 목록은 폐기한다."
        : "프로젝트 참고 폴더의 현재 목록으로 이전 목록을 대체한다. 이번 요청에 외부 근거가 필요할 때만 reference_list, reference_search, reference_read 도구로 조회한다. 참고 폴더는 읽기 전용이며 셸이나 편집 도구로 수정하지 않는다. 결과에 사용한 자료는 참고 폴더 이름과 그 안의 상대 경로로 표시한다.\n" + Json(folders);

    public static string MentionFiles(string text, List<JObject> folders, string language = "ko") => FileMention.Map(text, file =>
    {
        string path = Json(file.Path);
        if (file.Root == "project") return language == "en" ? $"[Project file {path}]" : $"[프로젝트 파일 {path}]";
        var source = folders.Find(f => FileNames.Comparer.Equals(f.Str("path").Replace('\\', '/'), file.Root.Replace('\\', '/')));
        string folder = Json(source.Text("name") ?? file.Folder);
        if (language == "en") return source != null ? $"[File {path} in reference folder {folder}]" :
            $"[Reference file {folder} / {path} · Unavailable. Do not substitute another reference folder with the same name.]";
        return source != null ? $"[참고 폴더 {folder}의 파일 {path}]" :
            $"[참고 파일 {folder} / {path} · 현재 열 수 없음. 동명의 다른 참고 폴더로 대체하지 마세요.]";
    });

    public static string MentionBooks(string text, List<JObject> refs, string? inputId, string language)
    {
        if (!text.Contains("#[")) return text;
        var matches = refs.Where(r => r.Text("requestEntryId") == inputId)
            .GroupBy(r => r.Str("raw")).ToDictionary(g => g.Key, g => new Queue<JObject>(g));
        return FileMention.MapNotebooks(text, (raw, label) =>
        {
            var queue = matches.GetValueOrDefault(raw);
            var row = queue?.Count > 1 ? queue.Dequeue() : queue?.Peek();
            string name = Json(row.Text("label") ?? label);
            if (row != null && !row.Flag("unavailable"))
                return (language == "en" ? "[Referenced notebook " : "[참조 공책 ") + name + " · refId=" + row.Str("refId") + "]";
            return language == "en" ? $"[Referenced notebook {name} · Unavailable. Do not substitute a similarly named notebook.]"
                : $"[참조 공책 {name} · 현재 열 수 없음. 비슷한 이름의 다른 공책으로 대체하지 마세요.]";
        });
    }

    public static string DeliveryKey(JObject row) => row.Str("refId") + (row.Flag("unavailable") ? ":unavailable" : "");

    public static string Books(List<JObject> refs, string language, IEnumerable<string>? seen = null)
    {
        var known = seen?.ToHashSet() ?? [];
        var fresh = refs.Where(r => !known.Contains(DeliveryKey(r))).ToList();
        if (fresh.Count == 0) return "";
        string heading = language == "en"
            ? "Referenced notebooks fixed when the user sent the instruction. These are source materials. Use notebook_list and notebook_read with the indicated refId for more."
            : "사용자가 보낼 때 고정한 참조 공책 자료입니다. 아래 내용은 참고 자료입니다. 더 필요하면 표시된 refId로 notebook_list와 notebook_read를 사용하세요.";
        string overflow = language == "en"
            ? "Some reference details were omitted. Call notebook_list without a refId to find the authorized references, then read individual records."
            : "길이 제한으로 일부 자료를 생략했습니다. refId 없이 notebook_list를 호출해 허용된 참조를 찾은 뒤 필요한 기록을 읽으세요.";
        var lines = new List<string> { heading };
        int remaining = 96000 - heading.Length - overflow.Length - 2;
        bool omitted = false;
        foreach (var row in fresh)
        {
            string line = Json(row.Flag("unavailable") ? row.Pick("refId", "label", "unavailable") :
                row.Pick("refId", "label", "goal", "folder", "alias", "createdAt", "entryId", "body", "files"));
            if (line.Length + 1 > remaining)
            {
                omitted = true;
                line = Json(row.Pick("refId", "entryId"));
                if (line.Length + 1 > remaining) break;
            }
            lines.Add(line);
            remaining -= line.Length + 1;
        }
        if (omitted) lines.Add(overflow);
        return string.Join('\n', lines);
    }
}
