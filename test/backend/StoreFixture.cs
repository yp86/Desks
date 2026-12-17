using System.Reflection;
using System.Text;
using Desks;
using Newtonsoft.Json.Linq;
using static Desks.Documents;

// Local test harness, not linked into Desks.Server. It lets the same JS regression
// cases exercise the C# transaction code, including SQL fault-injection triggers.
internal sealed class StoreFixture
{
    private readonly Dictionary<string, (InvocationUsage Usage, JArray Rows)> trackers = [];
    private readonly Dictionary<int, Store> stores = [];
    private static readonly Dictionary<string, MethodInfo> Methods = typeof(Store)
        .GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly)
        .Where(m => !m.IsSpecialName && !m.IsGenericMethod && m.Name != "Dispose")
        .ToDictionary(m => m.Name, StringComparer.OrdinalIgnoreCase);

    public async Task Run()
    {
        using var input = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8);
        await using var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        try
        {
            while (await input.ReadLineAsync() is { } line)
            {
                try { await output.WriteLineAsync(Json(new { value = Invoke(ParseObject(line)) })); }
                catch (Exception e)
                {
                    var error = e is TargetInvocationException { InnerException: { } inner } ? inner : e;
                    var known = error as DeskError;
                    await output.WriteLineAsync(Json(new { error = error.Message, code = known?.Code, details = known?.Details, stack = error.StackTrace }));
                }
            }
        }
        finally { foreach (var store in stores.Values) store.Dispose(); }
    }

    private static object? ConvertArgument(JToken? value, Type type)
    {
        if (value.Missing()) return null;
        if (type == typeof(byte[]) && value is JObject buffer && buffer.Text("type") == "Buffer")
            return buffer.ArrayOf("data").Values<byte>().ToArray();
        if (type.IsInstanceOfType(value)) return value;
        return value!.ToObject(type);
    }

    private object? Invoke(JObject call)
    {
        int key = call.Int("key");
        string name = call.Str("method");
        var args = call.ArrayOf("args");
        if (name == "open")
        {
            stores.Add(key, new Store((string)args[0]!, args.ElementAtOrDefault(1).StringValue(), claimOwnership: false));
            return true;
        }
        if (name == "close")
        {
            if (stores.Remove(key, out var removed)) removed.Dispose();
            return true;
        }
        if (name == "provider.usage")
        {
            string id = (string)args[0]!;
            string action = (string)args[1]!;
            if (action == "start")
            {
                var rows = new JArray();
                var turn = new Turn((JObject)args[2], default) { Files = (JArray)args[5], OnUsage = row => rows.Add(row) };
                trackers[id] = (new InvocationUsage(turn, (string)args[3]!, (string)args[4]!), rows);
            }
            var (usage, published) = trackers[id];
            switch (action)
            {
                case "codexUpdate": usage.Codex(args[2] as JObject); break;
                case "claudeResult": usage.Claude((JObject)args[2]); break;
                case "finish": usage.Finish((string)args[2]!); trackers.Remove(id); break;
            }
            var output = new JArray(published);
            published.Clear();
            return output;
        }
        if (name == "build.decode" || name == "build.scope")
        {
            using var db = new Store(":memory:", "ko");
            return name == "build.decode" ? db.ReadBuildState((string)args[0]!) :
                ReviewInputs.Scope(db, (string)args[0]!, (JObject)args[1], (JObject)args[2], (JObject)args[3]);
        }
        if (name == "merge.conflict")
        {
            var actions = new List<string>();
            WorktreeMerges.MissingConflict(new DeskError("conflict", (string)args[0]!),
                () => actions.Add("cancel"), () => actions.Add("ended"), () => actions.Add("hold"));
            return actions;
        }
        if (name == "merge.retire")
        {
            string? retired = null;
            bool done = WorktreeMerges.RetireAttempt((JObject)args[0], (string)args[1]!, group =>
            {
                if ((bool)args[2]) throw new DeskError("pending", "holdsLease");
                retired = group;
            });
            return new { state = args[0], done, retired };
        }
        if (name == "build.requestEdit")
        {
            Store.RequestEdit((JObject)args[0], (int)args[1], args[2] as JObject, (string?)args[3]);
            return args[0];
        }
        if (name.StartsWith("consensus.", StringComparison.Ordinal))
        {
            if (name == "consensus.fields") return Agreement.Fields((JObject)args[0], (string)args[1]!);
            var ledger = args[0].OfType<JObject>().ToList();
            switch (name)
            {
                case "consensus.merge":
                    Agreement.Merge(ledger, (JObject)args[1], (string)args[2]!, (int)args[3]);
                    return ledger;
                case "consensus.accept":
                    Agreement.Accept(ledger, (string)args[1]!);
                    return ledger;
                case "consensus.summary": return Agreement.Summary(ledger);
                case "consensus.report":
                    using (var db = new Store(":memory:", "ko"))
                        return db.AgreedText((JObject)args[1], (string)args[2]!, (int)args[3], ledger);
            }
        }
        if (key == 0) return name switch
        {
            "protocol.body" => Validation.Body(args[0].Type == JTokenType.String ? (string?)args[0] : null, (string)args[1]!, (int)args[2]),
            "protocol.required" => Validation.Required(args[0].Type == JTokenType.String ? (string?)args[0] : null, (string)args[1]!, (int)args[2]),
            "language.message" => Messages.Format((string)args[0]!, (string)args[1]!, args[2] as JObject),
            "api.origin" => RequestRules.AcceptsOrigin((string?)args[0], args[1].Text("host"), args[1].Text("origin"), args[1].Text("sec-fetch-site")),
            "blind.failure" => Blind.Failure((JObject)args[0], (string)args[1]!),
            "flow.resume" => FlowRules.ResumeKind(args[0] as JObject, (JObject)args[1]),
            "storage.identity" => StorageRules.SameInstruction((JObject)args[0], (JObject)args[1], (JObject)args[2]),
            "storage.publication" => StorageRules.PublicationAction((string?)args[0]),
            "storage.resume" => Store.CanResumeReview((JObject)args[0], args[1] as JObject),
            "execution.dispatch" => ExecutionRules.CanDispatch((JObject)args[0]),
            "execution.hold" => ExecutionRules.HoldAfterStop((JObject)args[0]),
            "execution.status" => ExecutionRules.FailureStatus((bool)args[0], (bool)args[1]),
            "execution.disposition" => ExecutionRules.Disposition((JObject)args[0], (JObject)args[1], (JObject)args[2], (bool)args[3]),
            "build.userCheck" => Store.CanUserCheck((JObject)args[0]),
            "build.canApply" => ArtifactRules.CanApply((JObject)args[0], (JObject)args[1], (long)args[2], args[3].OfType<JObject>()),
            "build.compare" => IntentRecovery.Compare((JObject)args[0], (JObject)args[1], (string)args[2]!),
            "build.outcome" => TestCounts.Outcome(args[0] as JObject),
            "build.trx" => TestCounts.Trx((string)args[0]!),
            "patterns.constants" => new { minTasks = Store.MinimumTasks, prefix = Store.PatternPrefix },
            "build.mentions" => ReviewInputs.Mentions((string)args[0]!, (string)args[1]!),
            "build.audit" => Verification.AuditNetworkError(args[0].Values<string>().OfType<string>().ToArray(), (string)args[1]!),
            "build.plan" => PlanRules.Validate(args[0], "ko"),
            "notebook.local" => Store.LocalReferences((JObject)args[0],
                args[1].OfType<JObject>().Where(e => e.Text("author") == "user").ToList(),
                id => args[1].OfType<JObject>().FirstOrDefault(e => e.Text("id") == id)),
            "files.limit" => Desks.Files.Archive.FileLimit,
            "files.valid" => Desks.Files.FileNames.RequireValid((string?)args[0]),
            "files.name" => Desks.Files.FileNames.ReferenceName((string?)args[0]),
            "files.decode" => Desks.Files.References.Decode(AttachmentContent.Bytes(args[0])),
            "requests.taskName" => ConnectorRules.TaskName((string)args[0]!),
            "requests.selection" => Publication.Selection(args[0] as JObject),
            "requests.baseline" => Publication.Baseline((JObject)args[0]),
            "requests.failureAction" => Publication.FailureAction((string?)args[0], (bool)args[1], (bool)args[2]),
            "requests.summary" => ConnectorRules.Summary(args[0], (string)args[1]!),
            "provider.catalog" => Discovery.CodexCatalog(args[0] as JArray, args[1] as JArray),
            "provider.fast" => Discovery.ClaudeFastModels(args[0].StringValue() ?? ""),
            "provider.stage" => ModelRules.StageSeat((JObject)args[0], (string)args[1]!),
            "provider.validate" => ModelRules.Validate((JObject)args[0], args[1] as JObject, (bool)args[2]),
            "provider.codexWeek" => Limits.Codex(args[0]),
            "provider.claudeWeek" => Limits.Claude(args[0].StringValue()),
            "snapshot.private" => Desks.Files.FileNames.IsPrivate((string)args[0]!),
            "snapshot.material" => Changes.Material((JObject)args[0], (int?)args[1] ?? int.MaxValue),
            "snapshot.diff" => LineDiff.Unified((string)args[0]!, (string)args[1]!, (int)args[2], (int?)args[3] ?? int.MaxValue),
            "notebook.mentions" => SourceMaterial.MentionBooks((string)args[0]!, args[1].OfType<JObject>().ToList(), args[2].StringValue(), (string)args[3]!),
            "notebook.material" => SourceMaterial.Books(args[0].OfType<JObject>().ToList(), (string)args[1]!, args[2] is JArray seen ? seen.Values<string>().OfType<string>() : null),
            "provider.mcp" => Arguments.Mcp((JObject)args[0]),
            "notebook.prompt" => NotebookPrompt.Compose((JObject)args[0], (JObject)args[1]),
            "notebook.metadata" => NotebookPrompt.Metadata((JObject)args[0], (JObject)args[1]),
            "notebook.entries" => NotebookHistory.Entries((JObject)args[0], (JObject)args[1]),
            "notebook.attachments" => NotebookHistory.AttachmentIds((JObject)args[0], (JObject)args[1]),
            "notebook.references" => NotebookHistory.ReferenceIds((JObject)args[0], (JObject)args[1]),
            "notebook.schema" => Answers.Schema((JObject)args[0]),
            "notebook.readOnly" => Answers.ReadOnlyReview((JObject)args[0]),
            "notebook.pattern" => NotebookPrompt.Pattern((JObject)args[0]),
            "notebook.read" => Answers.Read(args[0] as JObject, (JObject)args[1], args[2].StringValue(), (string)args[3]!, args[4].StringValue()),
            "provider.skills" => SkillReads.Names((JObject)args[0],args[1].StringValue() ?? ""),
            "provider.readOnly" => ReviewGuard.ReadOnly(args[0].StringValue() ?? ""),
            "fileType" => FileTypes.Mime((string)args[0]!, AttachmentContent.Bytes(args[1])),
            "patterns.parse" => PatternAnalysis.ParseAnswer((string)args[0]!),
            "patterns.verify" => PatternAnalysis.Verify((JObject)args[0], (JObject)args[1], args[2].OfType<JObject>().ToList()),
            "renderDocument" => new DocumentPreview((string)args[1]!, (string)args[2]!).Render((string)args[0]!),
            "merge.invalidation" => WorktreeMerges.Invalidation((JObject)args[0], (JObject)args[1]),
            "merge.applied" => WorktreeMerges.AppliedCommit((JObject)args[0], (JObject)args[1]),
            "merge.prepare" => MergeTemplate.Prepare((JObject)args[0], (JObject)args[1], path => args[2].Text(path) is "100644" or "100755"),
            "merge.normalize" => MergeTemplate.Normalize((JObject)args[0]),
            _ => throw new MissingMethodException(name)
        };
        var store = stores[key];
        switch (name)
        {
            case "merge.wait": store.WaitForConflict((JObject)args[0], (string)args[1]!, (JObject)args[2], (bool)args[3]); return null;
            case "merge.release": store.ReleaseMerge((string)args[0]!); return null;
            case "merge.hold": store.HoldMerge((string)args[0]!, (string)args[1]!, (JObject)args[2], args[3].Values<string>().OfType<string>()); return null;
            case "merge.restore": store.RestoreMerge((string)args[0]!, (string)args[1]!, (JObject)args[2]); return null;
            case "exportFolder": return store.ExportFolder;
            case "displayLanguage": return store.Language;
            case "newConversationProvider": return store.ConversationProvider;
            case "db.get": case "db.all": case "db.exec": case "db.run":
                string target = name switch { "db.get" => "One", "db.all" => "All", _ => "Exec" };
                var query = typeof(Store).GetMethod(target, BindingFlags.Instance | BindingFlags.NonPublic)!;
                object? Result(string sql, object?[] values) => query.Invoke(store, [sql, values]);
                var sql = (string)args[0]!;
                var values = args.Skip(1).Select(v => v.Text("type") == "Buffer" ? ConvertArgument(v, typeof(byte[])) : v).ToArray();
                var output = Result(sql, values);
                return name == "db.run" ? new { changes = output, lastInsertRowid = ((JObject?)typeof(Store).GetMethod("One", BindingFlags.Instance | BindingFlags.NonPublic)!
                    .Invoke(store, ["SELECT last_insert_rowid() id", Array.Empty<object>()])).Long("id") } : output;
        }
        if (!Methods.TryGetValue(name, out var method)) throw new MissingMethodException(name);
        var parameters = method.GetParameters();
        var inputs = new object?[parameters.Length];
        for (int i = 0; i < inputs.Length; i++)
        {
            var param = parameters[i];
            inputs[i] = i >= args.Count && param.HasDefaultValue ? param.DefaultValue :
                ConvertArgument(args.ElementAtOrDefault(i), param.ParameterType);
        }
        var result = method.Invoke(store, inputs);
        return result is Task<JObject> pending ? pending.GetAwaiter().GetResult() : result;
    }
}
