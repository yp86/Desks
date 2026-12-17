using System.Text.RegularExpressions;

namespace Desks.Files;

// A path can be valid in a Git change list but still unsuitable for a prompt.
public static partial class FileNames
{
    private const RegexOptions IgnoreCase = RegexOptions.CultureInvariant | RegexOptions.IgnoreCase;

    [GeneratedRegex(@"(?:^|/)(?:\.env(?:\..*)?|\.npmrc|\.pypirc|\.git-credentials|\.netrc|_netrc|\.yarnrc\.yml|credentials\.json|id_(?:rsa|ed25519|ecdsa|dsa)|[^/]+\.(?:pem|pfx|p12|key|keystore))\z", IgnoreCase)]
    private static partial Regex SecretName();

    [GeneratedRegex(@"(?:^|/)\.(?:git|ssh|aws)(?:/|\z)", IgnoreCase)]
    private static partial Regex SecretDirectory();

    [GeneratedRegex("""[\\:\x00-\x1f<>|"?*]|[ .]\z|^(?:\.git|git~1)\z|^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|\z)""", IgnoreCase)]
    private static partial Regex InvalidSegment();

    public static bool IsPrivate(string name)
    {
        string relative = name.Replace('\\', '/');
        return SecretName().IsMatch(relative) || SecretDirectory().IsMatch(relative);
    }

    public static bool IsValid(string? name) =>
        !string.IsNullOrEmpty(name) && name.Split('/').All(s =>
            s is not ("" or "." or "..") && !InvalidSegment().IsMatch(s));

    public static string RequireValid(string? name) => IsValid(name) ? name! :
        throw new ArgumentException("지원하지 않는 파일 경로예요.");

    public static string ReferenceName(string? name)
    {
        if (name is "" or ".") return "";
        if (name is null) throw new ArgumentException("참고 폴더 안의 상대 경로를 입력해 주세요.");
        var relative = RequireValid(name.Replace('\\', '/'));
        if (IsPrivate(relative)) throw new ArgumentException("비공개 파일은 조회할 수 없어요.");
        return relative;
    }

    public static StringComparer Comparer =>
        OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;

    public static bool Contains(string root, string target)
    {
        string relative = Path.GetRelativePath(root, target);
        return relative != ".." && !relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal)
            && !Path.IsPathRooted(relative);
    }
}
