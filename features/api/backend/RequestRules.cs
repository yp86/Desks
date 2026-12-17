namespace Desks;

internal static class RequestRules
{
    public const string StillStopping = "실행을 중단하거나 종료를 확인한 뒤 일감을 삭제해 주세요.";
    public static bool AcceptsOrigin(string? expected, string? host, string? origin, string? fetchSite) =>
        !string.IsNullOrEmpty(expected) && "http://" + host == expected &&
        (string.IsNullOrEmpty(origin) || origin == expected) && fetchSite != "cross-site";
}
