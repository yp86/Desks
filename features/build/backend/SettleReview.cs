using System.Text.RegularExpressions;

namespace Desks;

internal sealed partial class Store
{
    private static readonly string[] FindingFields = ["criterion", "location", "repro", "actual", "expected"];

    private IEnumerable<JObject> OutsideItems(JObject result, JObject attempt, ReviewProofs proofs)
    {
        static string Signature(JObject f) => Json(FindingFields.Select(k => f.Text(k)?.Trim()));
        var included = proofs.Findings.Select(Signature).ToHashSet();
        foreach (var f in result.Rows("repairOutsideScope").Concat(result.Rows("outsideScope")))
        {
            if (!FindingFields.All(k => PlanRules.Content(f.Text(k))) || !proofs.Criteria.Any(c => Equal(c["id"], f["criterion"]))) continue;
            string signature = Signature(f);
            if (!included.Add(signature)) continue;
            yield return f.Pick(FindingFields).Assign(new
            {
                kind = "outsideScope", attempt = attempt["id"], problemKey = Archive.Digest("outsideScope:" + signature),
                title = Msg("{criterion} · 재검토 범위 밖 제안", f), detail = Msg("{location} · {repro} · {actual} → {expected}", f)
            });
        }
    }

    private JObject DeferredFinding(JObject s, JObject f, JObject definition, JObject attempt, JObject? proof)
    {
        string cause = f.Str("cause");
        object?[] source = cause switch
        {
            "environment" => [proof?["argv"], proof?["stage"], Regex.Replace(proof.Str("environmentError"),
                @"(?i)exec-[\da-f-]{36}|\.desks-tmp-[A-Za-z\d]{6}", "<copy>")],
            "criterion" => [proof?["path"], proof?["line"], proof?["rule"]],
            _ => [f["location"], f["repro"], f["actual"]]
        };
        string problemKey = Archive.Digest(Json(new object?[] { cause, definition["id"], definition["expect"], definition["method"], definition["argv"], source }));
        string title = Msg(cause switch
        {
            "external" => "{title} · {id} 작업 밖 원인", "criterion" => "{title} · {id} 기준 문구 문제", _ => "{title} · {id} 실행 환경 문제"
        }, new { title = Unit(s, s.Int("unit")).Text("title"), id = f["criterion"] });
        var item = f.Pick("criterion", "repro", "location").Assign(new
        {
            kind = cause, criterionExpect = definition["expect"], problemKey, attempt = attempt["id"], title,
            detail = $"{f["actual"]} → {f["expected"]} ({f["location"]})"
        });
        if (f.Flag("id")) item["issueId"] = f["id"];
        if (proof?.ContainsKey("recordId") == true) item["proofRecord"] = proof["recordId"];
        return item;
    }

    private void AcceptReview(JObject s, JObject attempt, JObject result, ReviewProofs proofs, string reviewer, List<JObject> deferred)
    {
        var checks = new List<JObject>();
        string title = Unit(s, s.Int("unit")).Str("title");
        var pending = new List<JObject>();
        foreach (var c in proofs.Criteria)
        {
            var finding = deferred.Find(f => Equal(f["criterion"], c["id"]));
            bool user = c.Text("method") == "userCheck";
            var e = finding != null ? proofs.FindingProof(finding) : user ? proofs.UserChecks.Find(e => Equal(e["criterion"], c["id"])) : proofs.Proof(c);
            var check = c.Pick("id", "expect", "required", "method");
            if (e != null) check.Assign(e.Pick("provider", "pass", "observation", "recordId", "tests"));
            if (finding != null) check.Assign(new { pass = (bool?)null, observation = finding["actual"], cause = finding["cause"] });
            checks.Add(check);
            if (user && proofs.Proof(c) == null && finding == null)
                pending.Add(Obj(new
                {
                    kind = "userCheck", title = Msg("{title} · 직접 확인 {id}", new { title, id = c["id"] }),
                    detail = Msg("구현 후 직접 확인해 주세요: {expect}", c)
                }));
        }
        AddFollowUps(s, pending);
        int verdicts = s.Int("verdicts") + (deferred.Count == 0 ? 1 : 0);
        Advance(s, reviewer);
        var approved = s.Rows("approved").Last();
        approved.Assign(new { checks, closed = result.ArrayOf("closed"), attempt = attempt["id"], verdicts }).Assign(result.Pick("comparedAt"));
        if (deferred.Count > 0) approved["causes"] = new JArray(deferred.Select(f => f.Str("cause")).Distinct());
    }

    private void ReviewSubmission(string id, JObject s, JObject attempt, JObject result, JObject receipt)
    {
        if (!Equal(attempt["provider"], s["reviewer"]) || Equal(s["writer"], s["reviewer"])) throw new DeskError("상대 좌석의 확인이 필요해요.");
        var checks = BuildUserChecks(id, s.Str("version"), s.Str("input"));
        var proofs = new ReviewProofs(s, attempt, result, checks, Language);
        var recorded = result.With(new { evidence = proofs.Evidence });
        receipt["result"] = recorded;
        if (proofs.Problems.Count > 0)
        {
            recorded["verificationProblems"] = Token(proofs.Problems);
            string detail = string.Join("\n", proofs.Problems.Select(p => p.Text("message")));
            if (proofs.Problems.Any(p => proofs.Criteria.Any(c => Equal(c["id"], p["criterion"]) && c.Text("method") == "userCheck")))
                throw new DeskError(Msg("검증 미완료") + "\n" + detail);
            receipt["disposition"] = "invalid";
            string key = Json(new object?[] { s["unit"], s["version"], s["input"], s["criteriaVersion"] });
            if (s.Text("reviewRetry") != key)
            {
                s.Assign(new { reviewRetry = key, attempt = (JObject?)null, message = "" });
                s.ArrayOf("clarifications").Add(detail);
            }
            else
            {
                AddFollowUps(s, [Obj(new
                {
                    kind = "unresolved", title = Msg("{title} · 검증 미완료", new { title = Unit(s, s.Int("unit")).Text("title") }), detail
                })]);
                Advance(s, "held");
            }
            return;
        }
        s["reviewRetry"] = null;
        if (result.ArrayOf("repairOutsideScope").Count + result.ArrayOf("outsideScope").Count > 0)
            AddFollowUps(s, OutsideItems(result, attempt, proofs));
        if (result.Text("verdict") == "approve") { AcceptReview(s, attempt, result, proofs, s.Str("reviewer"), []); return; }
        if (result.Text("verdict") != "revise") throw new DeskError("검토 판정을 확인해 주세요.");
        if (proofs.Findings.Count == 0) throw new DeskError("재현 조건과 통과 기준이 있는 지적이 필요해요.");
        int serial = Math.Max(s.Int("issueSerial"), s.Rows("issues").Select(f =>
            int.TryParse(f.Str("id").AsSpan(1), out var n) ? n : 0).DefaultIfEmpty().Max());
        var issues = new JArray(s.Rows("issues").Where(f => !proofs.Confirmed(f)));
        s["issues"] = issues;
        var outside = proofs.Findings.FindAll(ReviewProofs.Deferred);
        var follow = new List<JObject>();
        foreach (var f in proofs.Findings)
        {
            var definition = proofs.Criteria.Find(c => Equal(c["id"], f["criterion"]));
            if (definition == null || !FindingFields.All(k => PlanRules.Content(f.Text(k)))) throw new DeskError("수정 요청의 재현 조건·실제 결과·통과 기준·위치를 확인해 주세요.");
            var old = issues.OfType<JObject>().FirstOrDefault(i => Equal(i["id"], f["id"]));
            if (old != null && !Equal(old["criterion"], f["criterion"])) throw new DeskError("지적의 기준 연결은 재계획에서 확인해 주세요.");
            if (ReviewProofs.Deferred(f))
            {
                old?.Remove();
                follow.Add(DeferredFinding(s, f, definition, attempt, proofs.FindingProof(f)));
                continue;
            }
            var details = f.With(new { version = s["version"], criteriaVersion = s["criteriaVersion"], criteriaDefinition = definition });
            if (old != null) old.Assign(details);
            else issues.Add(details.Assign(new { id = "F" + ++serial }));
        }
        s["issueSerial"] = serial;
        AddFollowUps(s, follow);
        if (outside.Count == proofs.Findings.Count && issues.Count == 0)
        {
            string reviewer = outside.Select(f => f.Text("cause")).Distinct().Count() == 1 ? outside[0].Str("cause") : "deferred";
            AcceptReview(s, attempt, result, proofs, reviewer, outside);
            return;
        }
        s["lastReview"] = s.Pick("unit", "version", "input").Assign(new { criteria = proofs.Criteria });
        s.Assign(new { verdicts = s.Int("verdicts") + 1, attempt = (JObject?)null, phase = "implement" });
        if (s.Int("verdicts") >= 3) HoldUnresolved(id, s, result, proofs);
    }

    private void HoldUnresolved(string id, JObject s, JObject result, ReviewProofs proofs)
    {
        bool writerOwns = OwnerOf(id) != s.Text("reviewer");
        string description = Msg(writerOwns ?
            "v{number}을 세 번 검토해도 지적이 남았어요. 공책 담당 AI(제출 쪽)의 판단으로 받아들이고 넘어갔어요." :
            "v{number}을 세 번 검토해도 지적이 남았어요. 공책 담당 AI(검토 쪽)가 짚은 문제가 남은 채 넘어갔어요.", s);
        var detail = s.Rows("issues").Select(f => $"{f["criterion"]} [{Msg("코드 결함")}]: {f["actual"]} → {f["expected"]} ({f["location"]})");
        AddFollowUps(s, [Obj(new
        {
            kind = "unresolved", title = Msg("{title} · 제출 판본 미합의", new { title = Unit(s, s.Int("unit")).Text("title") }),
            detail = description + " · " + string.Join(" / ", detail) + " · " + Msg("남은 조치: 이어서 구현하며 고치거나, 코드로 닫을 수 없는 지적이면 수용해 주세요."),
            issues = s.Rows("issues").Select(f => f.Pick("id", "criterion", "actual", "expected", "location").Assign(new { cause = "work" }))
        })]);
        Advance(s, "held");
        s.Rows("approved").Last()["checks"] = new JArray(proofs.Criteria.Select(c =>
        {
            var e = result.Rows("evidence").LastOrDefault(e => Equal(e["criterion"], c["id"]) && Equal(e["method"], c["method"]));
            var check = c.Pick("id", "expect", "required", "method").Assign(new { pass = e?["pass"] });
            return e == null ? check : check.Assign(e.Pick("provider", "recordId", "tests"));
        }));
    }
}
