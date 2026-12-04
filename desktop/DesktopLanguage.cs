using System.Globalization;
using System.Resources;

namespace Desks;

internal static class DesktopLanguage
{
    static readonly ResourceManager Resources = new("Desks.Labels", typeof(DesktopLanguage).Assembly);
    internal static CultureInfo Culture { get; private set; } = CultureInfo.CurrentUICulture;

    internal static bool Set(string? language)
    {
        if (string.IsNullOrWhiteSpace(language) || language == Culture.Name) return false;
        try { Culture = CultureInfo.GetCultureInfo(language); }
        catch (CultureNotFoundException) { return false; }
        return true;
    }

    internal static string Caption(string key) => Resources.GetString(key, Culture)
        ?? throw new MissingManifestResourceException($"Missing desktop label: {key}");
}
