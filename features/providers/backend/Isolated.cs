using System.Text;

namespace Desks;

internal static partial class ProviderRunner
{
    private static object PageSchema => new { name = ToolSet.Str, offset = new { type = "integer", minimum = 0 } };
    private static JObject Page(JObject args, string? text, int size, string message)
    {
        int start = args.Int("offset", args.ContainsKey("offset") ? -1 : 0);
        if (text == null || start < 0 || start > text.Length) throw new DeskError(message);
        int end = start + Math.Min(size, text.Length - start);
        return Obj(new { name = args["name"], text = text[start..end], next = end < text.Length ? end : (int?)null });
    }

    private static async Task<JObject> ReviewSeat(Turn turn, string[]? command, string? parent)
    {
        var run = turn.Run;
        var review = run.Child("consensusReview")!;
        var prompt = Review.Prompt(review, run.Child("reviewTurn"));
        var tools = new ToolSet();
        tools.Sync("review_read", "고정 자료의 본문을 읽습니다. next를 offset에 넣어 이어 읽으세요.", PageSchema, ["name"],
            args => Page(args, review.Child("sources").Text(args.Str("name")), 8000, "자료 이름과 시작 위치를 확인해 주세요."));
        await using var workspace = new CliWorkspace("consensus-review", parent);
        await workspace.Tools(run, tools, turn.Cancellation);
        run.Assign(new { sessionId = (string?)null, folder = workspace.Folder });
        var isolated = new Turn(run, turn.Cancellation)
        {
            OnUsage = turn.OnUsage, OnOutput = turn.OnOutput, OnRetry = turn.OnRetry,
            OnActivity = entry => { if (entry.Text("type") == "codex-retry") turn.OnActivity?.Invoke(entry); },
            OnControl = run.Text("provider") == "codex" ? _ => { } : null
        };
        return await workspace.Invoke(isolated, prompt, command);
    }

    private static async Task<JObject> Patterns(Turn turn, JObject analysis, string[]? command)
    {
        var run = turn.Run;
        var ct = turn.Cancellation;
        var names = analysis.ArrayOf("files").Select(f => f.StringValue() ?? f.Str("name"))
            .Where(n => n.Length > 0 && n.IndexOfAny(['/', '\\', ':', '\0']) == -1 && n is not ("." or "..")).Distinct().ToList();
        if (analysis.Text("dir") is not { Length: > 0 } dir || names.Count == 0) throw new DeskError("분석할 작업 방식 자료를 찾을 수 없어요.");
        var tools = new ToolSet();
        tools.Sync("work_pattern_list", "분석 자료 파일 목록을 확인합니다.", new { }, [], _ => Obj(new { files = names }));
        tools.Add("work_pattern_read", "목록에 있는 분석 자료 파일의 본문을 읽습니다. next를 offset에 넣어 이어 읽으세요.",
            PageSchema, ["name"], async args =>
            {
                if (args.Text("name") is not { } name || !names.Contains(name)) throw new DeskError("목록에 있는 자료 이름을 선택해 주세요.");
                string file = Path.Join(dir, name);
                var before = FileIdentity.Get(file);
                if (!before.Regular || !before.At(file) || before.Links != 1) throw new DeskError("일반 파일만 읽을 수 있어요.");
                await using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read, 65536, FileOptions.Asynchronous);
                if (FileIdentity.Get(stream.SafeFileHandle) != before) throw new DeskError("파일이 바뀌었어요. 다시 조회해 주세요.");
                using var reader = new StreamReader(stream, Encoding.UTF8);
                return Page(args, await reader.ReadToEndAsync(ct), 16000, "시작 위치를 확인해 주세요.");
            });
        await using var workspace = new CliWorkspace("pattern-cli");
        await workspace.Tools(run, tools, ct);
        run.Assign(new { folder = workspace.Folder, sessionId = (string?)null, requestIntake = true, needsConversationTitle = false });
        var prompt = string.Join("\n\n", new[] { run.Str("prompt"), NotebookPrompt.PatternInstruction, "읽을 수 있는 자료 파일: " + Json(names) }
            .Where(s => !string.IsNullOrEmpty(s)));
        var isolated = new Turn(run, ct)
        {
            OnUsage = turn.OnUsage, OnOutput = turn.OnOutput, OnRetry = turn.OnRetry, OnSpawn = turn.OnSpawn, OnActivity = turn.OnActivity
        };
        return await workspace.Invoke(isolated, prompt, command);
    }
}
