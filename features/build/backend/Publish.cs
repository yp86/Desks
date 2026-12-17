using static Desks.WorkspaceFiles;

namespace Desks;

internal sealed partial class BuildRunner
{
    private async Task<JObject> Publish(JObject intent)
    {
        if (baseline.Flag("folderId") && !Equal(archive["folderId"], baseline["folderId"]))
            throw new DeskError("프로젝트 폴더가 교체되어 적용을 멈췄어요.");
        if (DecisionsChanged()) throw new DeskError("프로젝트 결정이 달라졌어요. 변경된 기준을 확인해야 해요.");
        var submitted = intent.Strings("paths").ToHashSet();
        var paths = protectedPaths.Union(submitted).Union(s.Strings("externalPaths")).ToArray();
        var before = intent.Child("before")!;
        var after = intent.Child("after")!;
        var files = new JObject();
        foreach (string name in paths) files[name] = submitted.Contains(name) ? after[name] : ExpectedFiles[name];

        JObject? Changed(IEnumerable<string> names, string description)
        {
            var changed = names.Where(n => !Same(files[n], CurrentFiles[n])).ToArray();
            if (changed.Length == 0) return null;
            var layer = Save("external", new { paths = changed, expected = s["expected"], current = Overlay(new(), CurrentFiles, changed) });
            return Obj(new { drift = "submission", driftPaths = changed, layer, message = Message(description) });
        }

        if (Changed(paths.Except(submitted), "이전 제출 파일이 구현 중 바뀌었어요.") is { } earlier) return earlier;
        ReviewInputs.Check(unit, Overlay(CurrentFiles, files, paths));
        var remaining = new List<ExclusiveApply.Edit>();
        foreach (string path in submitted)
        {
            var current = CurrentFiles[path];
            switch (ArtifactRules.EditStatus(before[path], after[path], current))
            {
                case "applied": continue;
                case "changed":
                    Save("external", new { path, before = before[path], proposed = after[path], current });
                    return Obj(new { drift = "submission", driftPaths = new[] { path }, message = Message("작업 변경을 적용하는 동안 프로젝트 파일이 바뀌었어요.") });
                default:
                    remaining.Add(new(path, before[path].Text("hash"), after[path].Missing() ? null : await Blob(dir, after[path], ct)));
                    break;
            }
        }
        if (remaining.Count != 0)
        {
            ct.ThrowIfCancellationRequested();
            string grant = Path.Join(dir, "apply-" + Uid());
            File.Open(grant, FileMode.CreateNew, FileAccess.Write, FileShare.None).Dispose();
            try
            {
                Save("intent", intent.With(new { grant }), (key, _) => new { pending = key });
                ExclusiveApply.Apply(root, grant, remaining, () =>
                {
                    environment.BeforeWrite?.Invoke(id);
                    return ArtifactRules.CanApply(store.BuildState(id), a, s.Long("decisionVersion"),
                        store.DecisionsAt(run.Str("projectId"), long.MaxValue));
                }, ct);
            }
            finally { File.Delete(grant); }
        }
        archive = await Capture(root, dir, ct);
        if (Changed(paths, "발행 직전 원본이 바뀌었어요.") is { } drift) return drift;
        ReviewInputs.Check(unit, CurrentFiles);
        JObject? versionBody = null;
        var declared = unit.ArrayOf("editPaths").Count > 0 && !unit.Strings("editPaths").Contains("*") ? unit.ArrayOf("editPaths") : null;
        if (!s.Flag("version") || submitted.Count > 0 || s.ArrayOf("externalPaths").Count > 0 || !Same(declared, version?["editPaths"]))
        {
            var edits = s.Rows("partialEdits").Concat(SubmissionScope.Applied(intent, submitted));
            var scope = await SubmissionScope.Collect(dir, declared, version, edits, files, s.ArrayOf("partialIntents").Count > 0 && !s.Flag("partialEdits"), ct);
            versionBody = Obj(new { number = s.Int("number") + 1, parent = s["version"], author = s["writer"], model = run["model"],
                unit = s["unit"], baseline = s["base"], previous = s["expected"], merges = intent.ArrayOf("merges"),
                paths, files, report = intent["report"] }).Assign(scope);
        }
        // Outside changes remain external even when present in the current input.
        var expectedNext = archive.With(new { files = Overlay(ExpectedFiles, CurrentFiles, submitted) });
        return Obj(new { publication = new { versionBody, inputBody = ReviewInputs.Selected(unit, CurrentFiles, paths),
            archive = expectedNext, externalOrigins = intent["externalOrigins"] }, report = intent["report"] });
    }
}
