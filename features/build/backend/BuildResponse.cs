using System.Text.RegularExpressions;
using static Desks.WorkspaceFiles;

namespace Desks;

internal sealed partial class BuildRunner
{
    private JObject Review(JObject payload, string raw)
    {
        var verified = new List<JObject>();
        var findings = payload.Rows("findings").Select(f =>
        {
            var item = f.With(new { proof = ReviewInputs.Proof(f.Text("proof")) ?? "" });
            if (f.Text("cause") == "external" && !outside.Any(n => ReviewInputs.Mentions(f.Text("location"), n)))
                item["cause"] = "work";
            return item;
        }).ToList();
        var claims = payload.Rows("checks").Concat(findings.Where(f => f.Flag("proof"))
            .Select(f => Obj(new { proof = f["proof"], observation = f["actual"] })));
        foreach (var claim in claims)
        {
            string? proof = ReviewInputs.Proof(claim.Text("proof"));
            var entry = evidence.Find(e => e.Text("proof") == proof);
            if (entry == null || verified.Any(v => v.Text("proof") == proof) ||
                !observed.Contains(entry.Text("method") == "command" ? "check" : entry.Str("method")) ||
                string.IsNullOrWhiteSpace(claim.Text("observation"))) continue;
            verified.Add(entry.With(new { observation = claim["observation"] }));
        }
        var reviewed = findings.Where(f => ReviewInputs.Scoped(f, ctx.Child("reviewScope"), unit, verified, ctx.Rows("userChecks"))).ToList();
        var elsewhere = findings.Except(reviewed).ToList();
        var result = payload.Pick("verdict", "closed", "report").Assign(new { raw, evidence = verified, comparedAt = Now() })
            .Assign(ctx.Pick("reviewScope"));
        if (payload.ContainsKey("findings")) result["findings"] = new JArray(reviewed);
        if (elsewhere.Count != 0) result["outsideScope"] = new JArray(elsewhere);
        return result;
    }

    private async Task<JObject> Request()
    {
        var tools = Tools();
        var seat = Path.Join(dir, "seat-" + id + "-" + sessionKey);
        Directory.CreateDirectory(seat);
        if (!FileIdentity.Get(seat).At(seat)) throw new DeskError("공책 보관 폴더의 경로를 확인해 주세요.");
        JObject? review = null;
        JObject payload, response;
        await using (var endpoint = new ToolEndpoint(tools))
        {
            var url = await endpoint.Start(ct);
            var configured = run.With(new
            {
                folder = seat, sessionId = previous.Text("id"), buildPrompt = InitialPrompt(), buildToolNames = tools.Entries.Keys,
                buildTools = run.Text("provider") == "claude" ? Obj(new { type = "http", url }) : Obj(new { url, default_tools_approval_mode = "approve" })
            });
            string? session = null;
            Task<JObject> Invoke() => environment.Execute(new Turn(configured, ct)
            {
                Store = store, OnRetry = turn.OnRetry, ObservedTools = observed, OnActivity = turn.OnActivity,
                // Build inputs are pinned to the original request, including after a plan answer or a lost session.
                Files = configured.Flag("sessionId") ? [] : turn.RestoreFiles?.Invoke() ?? turn.Files,
                OnProgress = turn.OnProgress, OnSkill = turn.OnSkill, OnUsage = turn.OnUsage, OnContext = turn.OnContext, OnOutput = turn.OnOutput,
                OnSpawn = pid => Save("process", new { attempt = a["id"], provider = a["provider"], pid, startedAt = Now() }),
                OnSession = value => { session = value; Save("session", new { attempt = a["id"], session }); }
            });

            JObject? repair = null, declined = null;
            JArray? repairOutside = null;
            string FullPrompt() => Prompt(repair == null ? ctx : ctx.With(repair), folders.Count > 0 ? folderPrompt : null);
            void Repeat(JObject note)
            {
                configured["sessionId"] = session;
                configured["buildPrompt"] = session != null ? Prompt(note, null) : Prompt(ctx.With(note), folders.Count > 0 ? folderPrompt : null);
            }
            while (true)
            {
                ct.ThrowIfCancellationRequested();
                session = null;
                try { response = await Invoke(); }
                catch (DeskError e) when (e.Code == "needsFreshSession" && configured.Flag("sessionId") && !ct.IsCancellationRequested)
                {
                    configured["sessionId"] = null;
                    configured["buildPrompt"] = FullPrompt();
                    response = await Invoke();
                }
                ct.ThrowIfCancellationRequested();
                session = response.Text("sessionId") ?? session ?? configured.Text("sessionId");
                if (!string.IsNullOrEmpty(session)) SaveSession(session);
                Save("response", response.Pick("text", "payload").Assign(new { attempt = a, provider = a["provider"], tools = observed }));
                if (commandBoundaryError != null) throw commandBoundaryError;
                if (response.Child("question") is { } question)
                {
                    if (declined != null) return Obj(new { question, report = response["text"] });
                    declined = question;
                    Repeat(Obj(new { attempt = a, declinedQuestion = question.Pick("text", "options", "questions"),
                        instruction = "사용자에게 묻지 않는 단계예요. 이 질문을 되돌리기 쉬운 가장 보수적인 선택으로 직접 정해 진행하고 payload.assumptions에 {topic,choice,reason}으로 남기세요." }));
                    continue;
                }
                try
                {
                    payload = response.Child("payload") ?? TryParse(Regex.Replace(response.Str("text"),
                        @"^['\x60]{3}(?:json)?\s*|\s*['\x60]{3}$", "", RegexOptions.IgnoreCase)) as JObject ??
                        throw new DeskError(Message("단계 응답의 JSON 형식을 확인해 주세요."));
                    if (stage == "plan") PlanRules.Validate(payload["units"], language, s);
                    if (stage == "review")
                    {
                        review = Review(payload, response.Str("text"));
                        var problems = new ReviewProofs(s, a, review, store.BuildUserChecks(id, s.Str("version"), s.Str("input")), language).Problems;
                        if (problems.Count > 0 && repair == null)
                        {
                            archive = await Capture(root, dir, ct);
                            if (Drift(payload) is { } drift) return drift;
                            var current = store.BuildState(id);
                            if (current.Flag("needsPlan") || current.Flag("stopRequested") ||
                                current.Child("attempt").Text("id") != a.Text("id") || DecisionsChanged()) return review;
                            Save("reviewRepair", Obj(new { attempt = a, problems }).Assign(review.Pick("outsideScope")));
                            repairOutside = review["outsideScope"] as JArray;
                            turn.OnProgress?.Invoke(Message("검토자가 같은 판본에서 누락되거나 맞지 않는 근거를 보완하고 있어요."));
                            repair = Obj(new { reviewValidation = new { problems, instruction = "같은 제출 판본에서 해당 기준의 근거 또는 원인 분류를 한 번 보완하고 전체 검토 판정을 다시 제출하세요." } });
                            Repeat(repair.With(new { attempt = a }));
                            continue;
                        }
                        if (repairOutside != null) review["repairOutsideScope"] = repairOutside;
                    }
                    Assumptions(payload, declined);
                    break;
                }
                catch (DeskError e) when (stage == "plan" && repair == null && !store.BuildState(id).Flag("needsPlan"))
                {
                    repair = Obj(new { planValidationError = e.Message });
                    turn.OnProgress?.Invoke(Message("계획 검증 오류를 확인해 AI가 계획을 한 번 보완하고 있어요."));
                    Repeat(repair.With(new { attempt = a }));
                }
            }
        }
        ct.ThrowIfCancellationRequested();
        if (commandBoundaryError != null) throw commandBoundaryError;
        if (planning)
        {
            if (stage == "plan" || Equal(payload["agree"], true))
                foreach (var item in (stage == "plan" ? payload : s).Rows("units").Skip(s.Int("unit"))) ReviewInputs.Check(item, source);
            return stage == "plan" ? Obj(new { units = payload["units"], issueChanges = payload.ArrayOf("issueChanges"), raw = response["text"] })
                : payload.Pick("agree", "reason").Assign(new { raw = response["text"] });
        }
        if (stage == "review")
        {
            archive = await Capture(root, dir, ct);
            if (Drift(payload) is { } drift) return drift;
            var required = Obj(new { criteria = unit.Rows("criteria").Where(c => c.Flag("required")) });
            if (payload.Text("verdict") == "approve" && ReviewInputs.Gaps(ReviewInputs.Selected(required, InputFiles, protectedPaths).Child("files")!).Count > 0)
                throw new DeskError("필수 검증 입력에 보관하지 못한 본문이 있어요.");
            return review!;
        }
        return await Propose(payload, response.Str("text"));
    }
}
