global using static Desks.Validation;

namespace Desks;

internal sealed class DeskError(string message, string? code = null, int status = 400, JObject? details = null)
    : Exception(message)
{
    public string? Code { get; } = code;
    public int Status { get; } = status;
    public JObject? Details { get; } = details;
}

internal static class Validation
{
    public static string Body(string? value, string label, int limit = 100000) =>
        string.IsNullOrWhiteSpace(value) || value.Length > limit
            ? throw new DeskError(label + "을(를) 확인해 주세요.") : value.TrimEnd();

    public static string Required(string? value, string label, int limit = 100000) => Body(value, label, limit).TrimStart();
    public static JObject Require(this JObject? row, string message) => row ?? throw new DeskError(message);
    public static bool Provider(string? id) => id is "codex" or "claude";
    public static string[] Providers => ["codex", "claude"];
    public static string ProviderLabel(string? id) => id == "codex" ? "Codex" : "Claude";
    public static string Other(string provider) => provider == "codex" ? "claude" : "codex";
    public static string FolderKey(string folder) => OperatingSystem.IsWindows() ? folder.ToLowerInvariant() : folder;
}
