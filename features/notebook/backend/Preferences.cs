using System.Text.RegularExpressions;

namespace Desks;

internal sealed partial class Store
{
    public string ConversationProvider => Setting("newConversationProvider") ?? "codex";

    public string SetNewConversationProvider(JObject data)
    {
        string provider = data.Str("provider");
        if (!Provider(provider)) throw new DeskError("좌석을 확인해 주세요.");
        Set("newConversationProvider", provider);
        return provider;
    }

    public string SetLanguage(JObject data)
    {
        if (data.Text("language") is not ("ko" or "en")) throw new DeskError("지원하는 표시 언어를 선택해 주세요.");
        Set("language", data.Str("language"));
        return data.Str("language");
    }

    public bool SetSeatCharactersHidden(JObject data)
    {
        if (data["hidden"]?.Type != JTokenType.Boolean) throw new DeskError("작업 좌석 캐릭터의 표시 여부를 선택해 주세요.");
        bool hidden = data.Flag("hidden");
        Set("seatCharactersHidden", hidden ? "true" : "false");
        return hidden;
    }

    internal static bool Runnable(string extension) => Regex.IsMatch(extension,
        @"^(?:exe|com|bat|cmd|ps1|psm1|psd1|vbs|vbe|js|jse|wsf|wsh|msi|msp|mst|scr|pif|lnk|url|hta|cpl|msc|reg|jar|appref-ms|application|gadget|inf|scf|settingcontent-ms|library-ms|search-ms|diagcab|appx|msix|appinstaller)\z",
        RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);

    private static string Opener(JObject data) => data.Text("app") is "desks" or "vscode" or "chrome" or "system"
        ? data.Str("app") : throw new DeskError("파일을 열 프로그램을 선택해 주세요.");

    public string SetMarkdownOpener(JObject data)
    {
        string value = Opener(data);
        Set("markdownOpener", value);
        return value;
    }

    private JObject FileOpenerRules() => ParseObject(Setting("fileOpenerRules") ?? "{}");

    public JObject SetFileOpenerRule(JObject data) => Tx(() =>
    {
        string name = Regex.Replace(data.Str("extension").Trim(), @"^\*?\.", "").ToLowerInvariant();
        if (!Regex.IsMatch(name, @"^[\p{L}\p{N}+-]{1,32}\z")) throw new DeskError("확장자를 확인해 주세요.");
        var rules = FileOpenerRules();
        if (data["app"].Missing()) rules.Remove(name);
        else
        {
            string app = Opener(data);
            if (app == "system" && Runnable(name)) throw new DeskError("실행 파일은 Windows 기본 앱으로 열 수 없어요.");
            rules[name] = app;
        }
        Set("fileOpenerRules", Json(rules));
        return rules;
    });
}
