using static Desks.WorkspaceFiles;

namespace Desks;

internal sealed partial class BuildRunner
{
    private static IEnumerable<string> Layers(JToken? tag) =>
        tag is JArray ids ? ids.Values<string>().OfType<string>() : tag.StringValue() is { } id ? [id] : [];

    private string ExistingWorkspace()
    {
        string name = s.Str("workspace");
        if (name.Length == 0 || name != Path.GetFileName(name) || name is "." or "..") throw new DeskError("작업본 폴더를 확인해 주세요.");
        var path = Path.Join(dir, name);
        if (!FileIdentity.Get(path).At(path)) throw new DeskError("작업본 폴더를 확인해 주세요.");
        return path;
    }

    private async Task PlanInputs()
    {
        if (s.Flag("pending")) IntentRecovery.Retire(store, id);
        archive = await Capture(root, dir, ct);
        source = CurrentFiles;
        unavailable = ReviewInputs.Gaps(source);
        deleted = Paths(source).Where(n => source[n].Missing()).ToList();
        unavailableHash = Archive.Digest(Json(new[] { unavailable, deleted }));
        ctx["unavailableInputs"] = Obj(new { count = unavailable.Count, examples = unavailable.Take(3), deletedCount = deleted.Count });
        if (s.Text("pending") is { } pending)
        {
            var intent = Get(pending);
            var comparison = IntentRecovery.Compare(intent, source, root);
            var prior = Get(s.Str("expected"));
            var applied = comparison.Where(f => f.Text("status") == "applied").Select(f => f.Str("path")).ToList();
            work = ExistingWorkspace();
            var editable = (await Capture(work, dir, ct)).Child("files")!;
            foreach (var file in comparison.Where(f => f.Text("status") != "applied"))
            {
                string name = file.Str("path");
                if (!Same(editable[name], intent.Child("after")?[name])) continue;
                var before = intent.Child("before")?[name];
                await WriteWork(work, name, before.Missing() ? null : await Blob(dir, before, ct), ct);
            }
            var reconciled = prior.With(new { files = Overlay(prior.Child("files")!, source, applied), comparison, intent = pending });
            Save("reconciled", reconciled, (key, _) => new { expected = key, pending = (string?)null,
                partialIntents = s.Strings("partialIntents").Append(pending),
                partialEdits = s.Rows("partialEdits").Concat(SubmissionScope.Applied(intent, applied)),
                externalPaths = s.Strings("externalPaths").Union(applied) });
            ctx["partialApplication"] = new JArray(comparison.Select(f => f.Pick("path", "status")));
        }
        if (stage == "plan" || s.Flag("preflightError"))
        {
            string? preflightError = null;
            try { await Verify(sandbox); }
            catch (Exception e) when (e is not DeskError { Code: "holdsLease" } && !ct.IsCancellationRequested)
            { preflightError = "구현 환경 확인 필요 · " + e.Message; }
            Patch(new { preflightError });
            ctx["preflightError"] = preflightError;
        }
    }

    private async Task LoadWorkspace()
    {
        archive = await Capture(root, dir, ct);
        if (s.Flag("preflightError") && stage == "implement")
        {
            await Verify(sandbox);
            Patch(new { preflightError = (string?)null });
        }
        if (stage == "implement" && !s.Flag("pending")) ReviewInputs.Check(unit, CurrentFiles);
        if (!s.Flag("base"))
        {
            if (stage != "implement") throw new DeskError("단위의 기준본이 없어요.");
            s["base"] = s["expected"] = Save("baseline", archive, (key, _) => new { @base = key, expected = key });
        }
        baseline = Get(s.Str("base"));
        expected = Get(s.Str("expected"));
        if (baseline.Flag("folderId") && !Equal(baseline["folderId"], archive["folderId"])) throw new DeskError("기준본을 만든 프로젝트 폴더가 교체됐어요.");
        if (s.Flag("workspace")) work = ExistingWorkspace();
        else
        {
            string name = "work-" + Uid();
            work = Path.Join(dir, name);
            await Materialize(dir, BaselineFiles, work, true, ct);
            Patch(new { workspace = name });
        }
        if (s.Text("version") is { } key)
        {
            version = Get(key);
            input = Get(s.Str("input"));
            protectedPaths = version.Strings("paths").ToList();
            if (stage == "implement" && !s.Flag("originHistoryLoaded"))
            {
                var history = Obj(s.Child("merges") ?? new()).Assign(s.Child("externalOrigins") ?? new());
                var seen = new HashSet<string>();
                for (var v = version; v != null; v = v.Text("parent") is { } parent && seen.Add(parent) ? Get(parent) : null)
                    foreach (var row in v.Rows("merges"))
                    {
                        string name = row.Str("path");
                        history[name] = new JArray(Layers(history[name]).Append(row.Str("layer")).Distinct().ToArray());
                    }
                s["externalOrigins"] = history;
                Patch(new { externalOrigins = history, originHistoryLoaded = true });
            }
        }
        if (s.Text("pending") is { } pending)
        {
            IntentRecovery.Revoke(Get(pending));
            archive = await Capture(root, dir, ct);
        }
        if (dir.EndsWith(".builds", StringComparison.Ordinal)) storage.Add(dir[..^7]);
        storage.Add(Path.Join(work, ".git", "HEAD"));
        if (BaselineFiles.Properties().FirstOrDefault(p => p.Value.Flag("stored")) is { } sample)
            storage.Add(Path.Combine(dir, "objects", sample.Value.Str("hash")));
    }

    private async Task<JObject?> ImplementationInputs()
    {
        await Verify(sandbox);
        if (s.Text("pending") is { } pending)
        {
            var intent = Get(pending);
            if (!Equal(intent["criteriaVersion"], s["criteriaVersion"]) || !Equal(intent["decisionVersion"], s["decisionVersion"]))
                return Obj(new { replan = true });
            if (!s.Flag("includeExternal") || Changes(ExpectedFiles, CurrentFiles).Count == 0) return await Publish(intent);
            var applied = intent.Strings("paths").Where(n => Same(CurrentFiles[n], intent.Child("after")?[n])).ToArray();
            expected["files"] = Overlay(ExpectedFiles, intent.Child("after")!, applied);
            s["externalPaths"] = new JArray(s.Strings("externalPaths").Union(applied).ToArray());
            s["partialEdits"] = new JArray(s.Rows("partialEdits").Concat(SubmissionScope.Applied(intent, applied)));
            s["expected"] = Save("applied", expected, (key, _) => new { expected = key, externalPaths = s["externalPaths"],
                partialIntents = s.Strings("partialIntents").Append(pending), partialEdits = s["partialEdits"], pending = (string?)null });
        }
        var external = Changes(ExpectedFiles, CurrentFiles);
        if (external.Count != 0 && await Rebase(external) is { } drift) return drift;
        source = (await Capture(work, dir, ct)).Child("files")!;
        ctx.Assign(new { previous = s["version"], changedPaths = protectedPaths, externalFiles = Paths(s.Child("merges")) });
        ctx.Assign(s.Pick("requiredMerges"));
        if (version != null) ctx["report"] = version["report"];
        if (ctx.ArrayOf("externalFiles").Count != 0)
            ctx["mergeInstructions"] = "외부 편집을 포함한 파일을 다시 고치거나 requiredMerges에 있는 경우 merge 도구로 세 내용을 비교하세요. 제출 JSON의 merges에 파일별 {path,hash,reason}을 적으세요.";
        return null;
    }

    private async Task<JObject?> Rebase(List<string> external)
    {
        var current = await Capture(work, dir, ct);
        var layer = Save("external", new { expected = s["expected"], paths = external, original = archive, working = current });
        var visible = Visible(ExpectedFiles);
        var conflict = external.Where(n => !Same(current.Child("files")?[n], visible[n])).ToHashSet();
        if ((conflict.Count > 0 || external.Any(protectedPaths.Contains)) && !s.Flag("includeExternal"))
            return Obj(new { drift = "submission", driftPaths = external, message = Message("저장해 둔 작업 기준과 지금의 프로젝트 파일이 달라요.") });
        if (conflict.Any(n => Truth(CurrentFiles[n]) && !CurrentFiles[n].Flag("stored")))
            throw new DeskError("외부 편집의 본문을 보관할 수 없어 병합을 보류했어요. " + string.Join(", ", conflict));
        foreach (var n in external)
        {
            var file = CurrentFiles[n];
            if (Truth(file) && !file.Flag("stored")) continue;
            if (!FileNames.IsPrivate(n)) await WriteWork(work, n, file.Missing() ? null : await Blob(dir, file, ct), ct);
        }
        var affected = external.Where(n => protectedPaths.Contains(n) || conflict.Contains(n));
        s["externalPaths"] = new JArray(s.Strings("externalPaths").Union(affected).ToArray());
        var merges = Obj(s.Child("merges") ?? new());
        var origins = Obj(s.Child("externalOrigins") ?? new());
        foreach (string n in external.Where(n => CurrentFiles[n].Flag("stored") || ExpectedFiles[n].Flag("stored")))
        {
            origins[n] = new JArray(Layers(origins[n] ?? merges[n]).Append(layer).Distinct().ToArray());
            merges[n] = layer;
        }
        s["merges"] = merges;
        s["externalOrigins"] = origins;
        s["requiredMerges"] = new JArray(s.Strings("requiredMerges").Union(conflict).ToArray());
        s["expected"] = Save("rebased", archive, (key, cur) => new
        {
            absorbed = cur.Strings("absorbed").Union(external).TakeLast(500), expected = key, includeExternal = false, pending = (string?)null,
            externalPaths = s["externalPaths"], merges, externalOrigins = origins, requiredMerges = s["requiredMerges"], mergeChoice = (string?)null
        });
        ctx["external"] = new JArray(external);
        expected = archive;
        return null;
    }
}
