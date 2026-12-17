namespace Desks;

// Use the same proof rules for previews and settlement. User checks come
// from the durable ledger and cannot be supplied by a model response.
internal sealed class ReviewProofs
{
    private readonly JObject state, attempt, result;
    private readonly string language;
    public List<JObject> UserChecks { get; }
    public List<JObject> Evidence { get; }
    public List<JObject> Criteria { get; }
    public List<JObject> Findings { get; }
    public List<JObject> Problems { get; } = [];

    public ReviewProofs(JObject state, JObject attempt, JObject result, List<JObject> checks, string language)
    {
        this.state = state;
        this.attempt = attempt;
        this.result = result;
        this.language = language;
        UserChecks = checks;
        Evidence = [.. result.Rows("evidence").Where(e => e.Text("method") != "userCheck"), .. checks];
        Criteria = state.ArrayOf("units")[state.Int("unit")].Rows("criteria").ToList();
        Findings = result.Text("verdict") == "revise" ? result.Rows("findings").ToList() : [];
        Check();
    }

    public static bool Deferred(JObject f) => f.Text("cause") is "external" or "criterion" or "environment";
    private bool Current(JObject e) => Equal(e["version"], state["version"]) && Equal(e["input"], state["input"]);
    private bool ThisTurn(JObject e) => Current(e) && Equal(e["provider"], state["reviewer"]) && Equal(e["attempt"], attempt["id"]);
    public JObject? Proof(JObject c) => Evidence.Find(e => Equal(e["criterion"], c["id"]) && e.Text("method") == c.Text("method") &&
        e.Flag("pass") && (c.Text("method") == "userCheck" ? e.Text("provider") == "user" && Current(e) : ThisTurn(e)));
    public JObject? FindingProof(JObject f) => Evidence.Find(e => PlanRules.Content(f.Text("proof")) &&
        Equal(e["proof"], f["proof"]) && Equal(e["criterion"], f["criterion"]) && ThisTurn(e));
    public bool Confirmed(JObject f) =>
        f.Int("criteriaVersion", state.Int("criteriaVersion")) == state.Int("criteriaVersion") &&
        result.ArrayOf("closed").Any(id => Equal(id, f["id"])) &&
        Criteria.Any(c => Equal(c["id"], f["criterion"]) && (Proof(c) != null ||
            c.Text("method") == "userCheck" && !UserChecks.Any(e => Equal(e["criterion"], c["id"]))));

    private void Problem(string id, string message) => Problems.Add(Obj(new { criterion = id, message = Messages.Format(language, message, new { id }) }));

    private void Check()
    {
        if (result.Text("verdict") == "revise" && Findings.Count == 0 && result.Rows("outsideScope").FirstOrDefault() is { } first)
            Problem(first.Str("criterion"), "{id} 지적이 재검토 범위 밖이에요. 열린 지적과 관련 변경에 대한 판정 및 현재 판본의 필수 검증 근거를 제출해 주세요.");
        foreach (var f in Findings)
        {
            var e = FindingProof(f);
            if (f.Text("cause") == "criterion" && !(e != null && e.Text("method") == "inspect" && e.Flag("rule") &&
                f.Str("actual").Contains(e.Str("rule")) && f.Str("location").Replace('\\', '/') == e.Str("path") + ":" + e["line"]))
                Problem(f.Str("criterion"), "{id} 기준 문구와 충돌하는 규칙의 원문·위치·확인 근거를 제출해 주세요.");
            if (f.Text("cause") == "environment" && !(e != null && e.Text("method") == "command" && Equal(e["pass"], false) &&
                e.Flag("environmentError") && f.Str("actual").Contains(e.Str("environmentError"))))
                Problem(f.Str("criterion"), "{id} 검증 명령에서 확인한 환경 오류와 근거를 제출해 주세요.");
            if (f.Flag("cause") && f.Text("cause") != "work" && !Deferred(f)) Problem(f.Str("criterion"), "{id} 지적의 분류를 확인해 주세요.");
        }
        bool allDeferred = Findings.Count != 0 && Findings.All(Deferred) && state.Rows("issues").All(i =>
            Confirmed(i) || Findings.Any(f => Equal(f["id"], i["id"]) && Equal(f["criterion"], i["criterion"])));
        if (result.Text("verdict") == "approve" || allDeferred)
        {
            foreach (var c in Criteria.Where(c => c.Flag("required")))
            {
                if (c.Text("method") == "userCheck" && UserChecks.Any(e => Equal(e["criterion"], c["id"]) && Equal(e["pass"], false)))
                    Problem(c.Str("id"), "{id} 직접 확인 결과가 실패예요. 관찰 내용을 검토하고 수정을 요청해 주세요.");
                if (c.Text("method") != "userCheck" && Proof(c) == null && !Findings.Any(f => Equal(f["criterion"], c["id"])))
                    Problem(c.Str("id"), "{id} 필수 기준을 확인해야 해요.");
            }
        }
        if (result.Text("verdict") == "approve")
            foreach (var issue in state.Rows("issues").Where(i => !Confirmed(i)))
                Problem(issue.Str("criterion"), "{id} 재확인하지 않은 지적이 남았어요.");
    }
}
