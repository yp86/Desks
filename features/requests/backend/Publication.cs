namespace Desks;

internal static class Publication
{
    public static JObject Selection(JObject? data)
    {
        var result = new JObject();
        if (data != null && !data["optionId"].Missing()) result["status"] = ConnectorRules.Id(data, "optionId");
        if (data != null && !data["body"].Missing()) result["reply"] = ConnectorRules.Id(data, "body");
        if (result.Count == 0) throw ConnectorRules.Error("invalid_selection");
        return result;
    }

    public static string Baseline(JObject detail) => Archive.Digest(Json(new[] { detail["body"], detail["replies"] }));

    public static string FailureAction(string? code, bool retried, bool recovering)
    {
        if (code == "temporary_failure" && !retried) return "retry";
        if (code == "outcome_unknown" || (recovering &&
            code is "auth_required" or "auth_expired" or "auth_revoked" or "forbidden" or "not_found"))
            return "unknown";
        return "failed";
    }
}
