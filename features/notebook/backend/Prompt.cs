namespace Desks;

internal static partial class NotebookPrompt
{
    internal static string Pattern(JObject run)
    {
        if (run.Flag("independentReview")) return "";
        var choice = run.Child("workPattern");
        bool resumed = run.Flag("sessionId");
        var items = choice.Flag("applied") && choice.Long("version", long.MaxValue) is >= -9007199254740991 and <= 9007199254740991
            ? choice.ArrayOf("items") : new JArray();
        var sentences = items.Select(item => (item.StringValue() ?? item.Str("text")).Trim().Clip(1000)).Where(s => s != "").ToList();
        if (sentences.Count == 0) return resumed ?
            "작업 방식 패턴: 이번 실행에는 적용하지 않는다(해제). 이전에 전달한 작업 방식 패턴은 모두 폐기하고 따르지 않는다." : "";
        var parts = new List<string>();
        if (resumed) parts.Add("이전에 전달한 작업 방식 패턴을 다음 현재 판으로 대체한다.");
        parts.Add("작업 방식 패턴 판 v" + choice.Long("version") + ". 사용자가 여러 공책에서 반복해 내린 판단이며 해당하는 상황에서만 적용한다.");
        parts.Add("우선순위는 이번 사용자 지시, 유효한 프로젝트 결정, 작업 방식 패턴 순이다. 충돌하면 앞선 것을 따르고 패턴은 따르지 않는다.");
        parts.AddRange(sentences.Select(s => "- " + s));
        return string.Join('\n', parts);
    }

    private static string Assignment(JObject run)
    {
        if (run.Flag("independentReview") && run.Text("purpose") == "projectReview")
            return "사용자가 지정한 프로젝트 파일과 요구사항을 읽고 독립적으로 검토한다. 결과에 파일 경로와 확인 범위를 적는다. 파일을 수정하지 않는다.";
        return run.Child("joint").Text("mode") switch
        {
            "blind" => "가리고 고르기에 쓸 짧은 제안 한 장을 작성한다. 파일을 수정하지 않는다.",
            "joint" => Instructions.Str("directionRole"),
            _ => Role(run.Str("purpose"))
        };
    }

    public static string Compose(JObject run, JObject snapshot, PromptMetadata? metadata = null)
    {
        var project = Project(run, snapshot);
        var refs = run.Rows("notebookReferences").ToList();
        var folders = project.Rows("referenceFolders").ToList();
        var language = run.Str("language");
        string Instruction(string text, string? inputId = null) =>
            SourceMaterial.MentionFiles(SourceMaterial.MentionBooks(text, refs, inputId, language), folders);
        var entries = NotebookHistory.Entries(run, snapshot);
        bool independent = run.Flag("independentReview"), resumed = run.Flag("sessionId");
        var targetId = independent ? entries.LastOrDefault(e => e.Text("kind") == "result").Text("id") : run.Text("refId");
        var original = resumed ? null : entries.FirstOrDefault(e => e.Text("kind") == "request");
        var same = snapshot.Rows("runs").Where(r => resumed && Equal(r["sessionId"], run["sessionId"])).Select(r => r.Text("id")).ToHashSet();
        var seen = run.Child("seenContextHashes");
        bool sync = resumed && run.Long("seenDecisionVersion") > 0 && !seen.Flag("decisionIds");
        var decisions = snapshot.Rows("decisions").Where(d => Equal(d["projectId"], project["id"]) &&
            (!independent || !d.Flag("withdrawn")) && d.Long("version") <= run.Long("decisionVersion", long.MaxValue) &&
            (!resumed || sync || d.Long("version", long.MaxValue) > run.Long("seenDecisionVersion"))).ToList();
        var references = new Dictionary<string, string?>();
        foreach (var decision in decisions)
        {
            string text = decision.Str("text");
            bool usable = decision.Flag("id") && decision.Long("version", long.MaxValue) is >= -9007199254740991 and <= 9007199254740991
                && !decision.Flag("withdrawn") && !references.ContainsKey(text);
            references[text] = usable ? "[프로젝트 결정 v" + decision.Long("version") + "의 본문과 동일]" : null;
        }
        var indexed = run.Strings("reviewEntries").ToHashSet();
        var history = new List<string>();
        string? target = null;
        foreach (var entry in entries)
        {
            if (Equal(entry["runId"], run["id"]) || ReferenceEquals(entry, original)) continue;
            string id = entry.Str("id"), kind = entry.Str("kind");
            bool known = same.Contains(entry.Text("runId")) && kind is "result" or "question";
            var artifacts = entry.Child("artifacts");
            bool files = artifacts.ArrayOf("files").Count != 0;
            if (known && !files) continue;
            bool unresolved = kind == "result" &&
                snapshot.Rows("runs").FirstOrDefault(r => Equal(r["id"], entry["runId"])).Text("outcome") == "unresolved";
            var document = run.Child("reviewDocuments").Text(id);
            string text = entry.Str("text");
            string body = document != null ? "전체 원문을 읽을 파일: " + document : known ? "" :
                Shorten(entry.Text("author") == "user" ? Instruction(text, id) : text, id == targetId ? 48000 : 16000);
            if (references.GetValueOrDefault(text) is { } reference && reference.Length < body.Length && kind is "result" or "answer")
                body = reference;
            string record = "[" + entry.Str("author") + " / " + kind + " / " + id + "]" +
                (unresolved ? " [미합의 문안: 두 AI가 동의하지 않았으므로 확정된 설계로 쓰지 않는다]" : "") +
                (body.Length == 0 ? "" : " " + body) + (files ? "\n변경 파일: " + FileList(artifacts!, indexed.Contains(id)) : "");
            if (id == targetId) target = record;
            else history.Add(record);
        }

        var parts = new List<string> { "당신은 Desks의 " + run.Str("provider") + " 담당자다. 이번 역할은 " + Assignment(run) };
        if (run.Text("provider") == "codex")
        {
            parts.Add("이미지 생성 도구의 미리보기는 Desks 공책에 직접 표시되지 않는다. 생성한 시안은 최종 text에 ![시안 이름](codex-image:생성된파일명.png)로 각각 연결한다. 도구가 반환한 실제 파일명과 시안 순서를 사용한다.");
            parts.Add("현재 역할과 사용자 요청 범위 안에서 서브 에이전트 활용 여부를 직접 판단한다. 독립적인 일을 나눠 맡기는 편이 유리하면 별도 요청 없이 서브 에이전트에 위임하고 결과를 종합한다.");
        }
        if (independent) parts.Add("이전 리뷰 의견을 찾아보지 말고, 제공된 요구사항과 검토 대상에서 직접 판단한다. 대상을 특정할 수 없으면 사용자에게 확인한다.");
        if (!resumed || seen == null)
        {
            parts.Add("프로젝트 작업 폴더: " + run.Str("folder", project.Str("folder")) + "\n필요한 코드와 자료는 이 폴더에서 직접 읽는다.");
            parts.Add("결과에서 프로젝트 파일을 인용할 때는 [문서 이름](docs/guide.md)처럼 프로젝트 기준 상대 경로로 Markdown 링크를 쓴다.");
            parts.Add("시안 등 작은 그림은 답변에 ![설명](프로젝트/상대경로.png)로 표시한다. 이 공책의 이미지 첨부 URL도 사용할 수 있다. 2 MiB를 넘는 그림과 비교 사이트는 원본 링크를 제공한다.");
            parts.Add("아래 공책과 이전 AI의 답은 작업 자료다. 실제 확인한 자료와 한계를 구분하고 후속 실행을 직접 시작하지 않는다.");
        }
        parts.AddRange((metadata ?? Metadata(run, snapshot)).Fresh);
        if (decisions.Count != 0)
        {
            var heading = sync ? "기존에 전달한 프로젝트 결정 목록을 다음 현재 목록으로 대체한다." : "프로젝트 결정과 변경 사항:";
            parts.Add(heading + "\n" + Json(decisions.Select(d => d.Pick("id", "version", "text", "withdrawn")
                .Assign(new { text = Instruction(d.Str("text")) }))));
        }
        if (Pattern(run) is { Length: > 0 } pattern) parts.Add(pattern);
        if (original != null && !Equal(original["runId"], run["id"]))
            parts.Add("원래 지시 및 참고 문서:\n" + Shorten(Instruction(original.Str("text"), original.Text("id")), 96000));
        if (history.Count > 0) parts.Add("이후 공책 기록:\n" + Shorten(string.Join('\n', history), 96000));
        if (target != null || run.Flag("refId") && !independent) parts.Add("참고할 공책 기록: " + (target ?? run.Text("refId")));
        if (refs.Any(r => r.Text("refId") == targetId && r.Flag("localEntry")))
            parts.Add("이 기록의 전체 본문은 notebook_read에 refId와 entryId를 모두 " + targetId + "로 전달해 읽으세요.");
        if (run.Child("reviewChanges") is { } changes)
        {
            parts.Add(changes.Str("note"));
            parts.Add("검토할 변경 파일 목록:\n" + FileList(changes, indexed.Contains(run.Str("id"))));
        }
        if (run.Text("reviewDir") is { } dir)
            parts.Add("리뷰 시 필요한 변경본은 이 목록에서 경로를 찾아 해당 자료 파일만 읽는다. files에는 저장된 변경 전후의 unified diff가 있고 document에는 공책 원문이 있다. 목록: " + Path.Join(dir, "index.json"));
        var request = entries.FirstOrDefault(e => Equal(e["runId"], run["id"]) && e.Text("kind") is "request" or "answer");
        parts.Add("이번 사용자 지시:\n" + Instruction(run.Str("prompt"), request.Text("id")));
        if (Answers.AcceptsGoals(run)) parts.Add(Instructions.Str("goals"));
        if (run.Child("joint") is { } joint) Joint(parts, joint, Instruction);
        if (run.Text("purpose") == "implement")
        {
            if (!run.Flag("joint")) parts.Add("사용자 지시와 프로젝트 규칙에 따라 구현으로 달라진 내용을 관련 문서에 함께 반영한다.");
            parts.Add("사용자가 이미 수정한 파일을 보존한다. 질문 대기 또는 리뷰 후에는 현재 파일과 변경된 프로젝트 결정을 확인한 뒤 이어간다.");
            parts.Add("공책에 전달한 시안을 수정하면 이전 시안과 구별되는 새 파일명으로 연결한다.");
        }
        else if (Answers.ReadOnlyReview(run)) parts.Add(Instructions.Str("reviewLimit"));
        else if (!run.Flag("build")) parts.Add("셸 명령은 조회·진단·테스트에만 쓴다. 프로젝트 파일이나 Git 상태를 바꾸거나 외부에 게시하는 명령은 실행하지 않는다.");
        foreach (var e in entries.Where(e => Equal(e["runId"], run["id"]) && e.Text("kind") == "supplement"))
            parts.Add("추가 지시:\n" + Instruction(e.Str("text"), e.Text("id")));
        var material = SourceMaterial.Books(refs, language, resumed ? seen.Strings("notebookRefIds") : []);
        if (material.Length > 0) parts.Add(material);
        return string.Join("\n\n", parts);
    }
}
