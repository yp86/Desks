namespace Desks;

internal static class StorageRules
{
    public static string? NotebookPurpose(string? purpose) => purpose == "design" ? "chat" : purpose;

    public static bool SameInstruction(JObject existing, JObject first, JObject request)
    {
        var mode = existing.Text("workPatternRequest") ??
            (existing["workPatternVersion"]?.Type == JTokenType.Null ? "auto" : "pinned");
        var purpose = existing.Flag("autoPurpose") ? "auto" : NotebookPurpose(existing.Text("purpose"));
        var source = request.Child("source");
        return existing.Text("deskId") == request.Text("deskId") && existing.Text("provider") == request.Text("provider")
            && purpose == request.Text("purpose") && existing.Flag("independentReview") == request.Flag("independentReview")
            && mode == request.Text("patternRequest")
            && (mode != "pinned" || Equal(existing["workPatternVersion"], request["workPatternVersion"]))
            && existing.Text("refId") == (request.Flag("refId") ? request.Text("refId") : null)
            && existing.Text("prompt") == request.Text("prompt")
            && Same(existing["blindReferenceRunId"], request["blindReferenceRunId"])
            && first.Text("inputOrigin") == source.Text("origin") && first.Text("inputAction") == source.Text("action");
    }

    public static string PublicationAction(string? state) => state switch
    {
        "unknown" => "hold", "succeeded" => "finish", _ => "clear"
    };
}
