namespace Desks;

internal sealed partial class Store
{
    public JObject? ModelSetting(string deskId, string provider, string kind) =>
        One("SELECT * FROM modelSettings WHERE deskId=? AND provider=? AND kind=?", deskId, provider, kind);

    public JObject SetSeat(JObject data, JObject? providers = null)
    {
        string id = data.Str("deskId"), provider = data.Str("provider");
        TaskOnDesk(id);
        if (data.ContainsKey("fast") && data["fast"]?.Type != JTokenType.Boolean) throw new DeskError("Fast 설정을 확인해 주세요.");
        var probe = providers.Child(provider);
        var pair = ModelRules.Validate(data, probe, true);
        if (providers != null) ModelRules.RequireFast(probe, pair.With(new { fast = data.Flag("fast") }), Language);
        Exec("UPDATE seats SET model=?,effort=?,fast=? WHERE deskId=? AND provider=?", pair["model"], pair["effort"], data.Flag("fast"), id, provider);
        return One("SELECT * FROM seats WHERE deskId=? AND provider=?", id, provider).Require("해당 AI 좌석을 찾을 수 없어요.");
    }

    public JObject SetModelSetting(JObject data, JObject? providers = null)
    {
        string id = data.Str("deskId"), provider = data.Str("provider"), kind = data.Str("kind");
        var task = TaskOnDesk(id);
        if (task == null) Project(id);
        if (!ModelRules.Kinds.Contains(kind) || (kind == "mergeChecks" && task != null) || (kind == "buildSummary" && provider != "codex"))
            throw new DeskError(InvalidSeat);
        var pair = ModelRules.Validate(data, providers.Child(provider));
        Exec("INSERT INTO modelSettings VALUES(?,?,?,?,?) ON CONFLICT(deskId,provider,kind) DO UPDATE SET model=excluded.model,effort=excluded.effort",
            id, provider, kind, pair["model"], pair["effort"]);
        return ModelSetting(id, provider, kind)!;
    }

    public bool SetAiSettings(JObject data, JObject? providers = null) => Tx(() =>
    {
        const string invalid = "저장할 AI 설정을 확인해 주세요.";
        if (data.Text("deskId") is not { } deskId || data.ArrayOf("settings").Count == 0) throw new DeskError(invalid);
        var seen = new HashSet<(string, string)>();
        foreach (var setting in data.ArrayOf("settings"))
        {
            if (setting is not JObject row || row.Text("provider") is not { } provider || !Provider(provider)
                || row.Text("kind") is not { } kind || (kind != "" && !ModelRules.Kinds.Contains(kind))
                || row.Text("model") == null || row.Text("effort") == null ||
                (row.ContainsKey("fast") && (kind != "" || row["fast"]?.Type != JTokenType.Boolean))) throw new DeskError(invalid);
            if (!seen.Add((provider, kind))) throw new DeskError("같은 AI와 호출 종류의 설정이 중복됐어요.");
            var values = row.With(new { deskId });
            if (kind == "")
            {
                values["fast"] ??= One("SELECT fast FROM seats WHERE deskId=? AND provider=?", deskId, provider).Flag("fast");
                SetSeat(values, providers);
            }
            else SetModelSetting(values, providers);
        }
        return true;
    });

    private List<JObject> CollaborationSeats(string id, JObject providers)
    {
        var seats = All("SELECT provider,model,effort,fast FROM seats WHERE deskId=?", id);
        foreach (var seat in seats)
        {
            if (!seat.Flag("model")) seat["model"] = providers.Child(seat.Str("provider")).Str("defaultModel");
            var settings = new JObject();
            foreach (var row in All("SELECT kind,model,effort FROM modelSettings WHERE deskId=? AND provider=? AND kind IN ('design','review','implement')", id, seat["provider"]))
                settings[row.Str("kind")] = row.Pick("model", "effort");
            seat["modelSettings"] = settings;
        }
        return seats;
    }

    private void CheckFast(IEnumerable<JObject> seats, JObject? providers, IEnumerable<(string Provider, string Kind)> checks, string mode = "start")
    {
        if (providers == null) return;
        foreach (var (provider, kind) in checks)
        {
            var seat = ModelRules.StageSeat(seats.First(s => s.Text("provider") == provider), kind);
            ModelRules.RequireFast(providers.Child(provider), seat, Language, mode);
        }
    }
}
