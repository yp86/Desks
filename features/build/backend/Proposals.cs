using static Desks.WorkspaceFiles;

namespace Desks;

internal sealed partial class BuildRunner
{
    private void Remember(List<JObject> items)
    {
        var have = store.BuildState(id).Rows("followUps").ToList();
        bool SameHeld(JObject f, JObject i) => i.Text("kind") == "held" && f.Text("kind") == "held" &&
            Equal(f["unit"], s["unit"]) && Equal(f["path"], i["path"]);
        var fresh = new List<JObject>();
        foreach (var item in items)
        {
            bool Duplicate(JObject f) => Equal(f["kind"], item["kind"]) && Equal(f["title"], item["title"]);
            if (item.Text("kind") != "held" && have.Any(Duplicate) || fresh.Any(Duplicate)) continue;
            fresh.Add(item.With(new { id = have.Find(f => SameHeld(f, item)).Text("id") ?? Uid(), unit = s["unit"],
                number = s["number"], version = s["version"], input = s["input"], criteriaVersion = s["criteriaVersion"] }));
        }
        if (fresh.Count > 0) Save("followUps", new { attempt = a["id"], items = fresh }, (key, cur) => new
        {
            followUps = cur.Rows("followUps").Where(f => !fresh.Any(i => SameHeld(f, i))).Concat(fresh.Select(i => i.With(new { record = key })))
        });
    }

    private void Assumptions(JObject payload, JObject? declined)
    {
        var choices = payload.Rows("assumptions").Where(x => x.Flag("topic") && x.Flag("choice")).Select(x => Obj(new
        {
            kind = "assumption", title = x["topic"]!.ToString().Clip(200),
            detail = ("선택: " + x["choice"] + (x.Flag("reason") ? " · 이유: " + x["reason"] : "")).Clip(600)
        })).ToList();
        if (declined != null && choices.Count == 0) choices.Add(Obj(new { kind = "assumption", title = declined.Str("text").Clip(200),
            detail = Message("AI가 기본값으로 정해 진행했어요. 선택 내용은 남기지 않았어요.") }));
        if (choices.Count != 0) Remember(choices);
    }

    private async Task<JObject> Propose(JObject payload, string text)
    {
        var proposed = (await Capture(work, dir, ct)).Child("files")!;
        var paths = Changes(Visible(ExpectedFiles), proposed);
        var origins = Obj(s.Child("merges") ?? new()).Assign(s.Child("externalOrigins") ?? new());
        var checks = paths.Where(origins.ContainsKey).Union(s.Strings("requiredMerges"));
        var held = new List<JObject>();
        string? Reason(string path) => payload.Rows("merges").FirstOrDefault(m => m.Text("path") == path &&
            !string.IsNullOrWhiteSpace(m.Text("reason"))).Text("reason") ?? payload.Text("report");
        foreach (string path in checks)
        {
            var original = ExpectedFiles[path];
            var after = proposed[path];
            bool kept = true;
            foreach (var layerId in Layers(origins[path]))
            {
                var layer = Get(layerId);
                if (!await SubmissionScope.KeepsExternal(dir, Get(layer.Str("expected")).Child("files")?[path],
                    layer.Child("original").Child("files")?[path], original, after, ct)) { kept = false; break; }
            }
            var signature = Archive.Digest(Json(new[] { path, original.Text("hash"), after.Text("hash") }));
            if (kept || s.Strings("mergeApprovals").Contains(signature)) continue;
            if (Truth(original) && !original.Flag("stored")) throw new DeskError("사용자 편집 본문을 보관할 수 없어 병합을 보류했어요. " + path);
            var recordId = Save("mergeChoice", new { path, before = original, after, reason = Reason(path), attempt = a["id"] });
            await WriteWork(work, path, original.Missing() ? null : await Blob(dir, original, ct), ct);
            var item = Obj(new { kind = "held", title = Message("{path} 변경 보류", new { path }), path, heldRecord = recordId,
                detail = Message("사용자가 고친 줄이 사라지는 병합이라 적용하지 않고 사용자 편집을 그대로 두었어요. AI가 제안한 내용은 판본·검증 이력의 기록 {record}에 있고, 이어서 구현할 때 함께 전달해요.", new { record = recordId }) });
            if (after.Flag("stored") && Decode(await Blob(dir, after, ct)) is { Length: > 0 } proposal) item["proposal"] = proposal.Clip(6000);
            held.Add(item);
        }
        if (held.Count > 0)
        {
            proposed = (await Capture(work, dir, ct)).Child("files")!;
            paths = Changes(Visible(ExpectedFiles), proposed);
            Remember(held);
        }
        bool HeldHere(JObject f) => f.Text("kind") == "held" && Equal(f["unit"], s["unit"]);
        var resolved = store.BuildState(id).Rows("followUps").Where(f => HeldHere(f) && paths.Contains(f.Str("path")) &&
            held.All(h => !Equal(h["path"], f["path"]))).Select(f => f.Str("path")).ToList();
        if (resolved.Count != 0) Save("followUps", new { attempt = a["id"], resolved }, (_, cur) => new
        {
            followUps = cur.Rows("followUps").Where(f => !(HeldHere(f) && resolved.Contains(f.Str("path"))))
        });
        if (paths.Count > 300 || paths.Sum(n => proposed[n].Long("size") + ExpectedFiles[n].Long("size")) > 8L * Archive.FileLimit)
            throw new DeskError("판본 보관 한도를 넘었어요. 작업 단위를 나눠 주세요.");
        if (paths.Any(n => Truth(proposed[n]) && !proposed[n].Flag("stored") || Truth(ExpectedFiles[n]) && !ExpectedFiles[n].Flag("stored")))
            throw new DeskError("적용 전후 바이트를 확보하지 못했어요.");
        archive = await Capture(root, dir, ct);
        var driftPaths = Changes(ExpectedFiles, CurrentFiles).Intersect(paths).ToList();
        if (driftPaths.Count > 0)
            return Obj(new { drift = "submission", driftPaths, message = Message("AI가 작업하는 동안 수정 대상 프로젝트 파일이 바뀌었어요.") });
        if (!s.Flag("version") && paths.Count == 0 && s.ArrayOf("externalPaths").Count == 0) throw new DeskError("첫 제출에 변경된 파일이 없어요.");
        var merges = Paths(s.Child("merges")).Select(path => new { path, layer = s.Child("merges")![path], reason = Reason(path) });
        return await Publish(Obj(new { paths, before = ExpectedFiles, after = proposed, merges, externalOrigins = origins,
            criteriaVersion = s["criteriaVersion"], decisionVersion = s["decisionVersion"], report = payload.Text("report") ?? text }));
    }
}
