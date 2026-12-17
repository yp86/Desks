using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Desks;

// stderr is not guaranteed to use the JSON stream's encoding on Korean Windows.
internal sealed class ProviderLog(Turn turn)
{
    private static readonly UTF8Encoding StrictUtf8 = new(false, true);
    private readonly HashSet<string> shell = [];
    private readonly Lock gate = new();
    private string diagnostic = "";
    private string Decode(string line)
    {
        var bytes = Encoding.Latin1.GetBytes(line);
        try { return StrictUtf8.GetString(bytes); }
        catch (DecoderFallbackException)
        {
            if (OperatingSystem.IsWindows() && CultureInfo.CurrentCulture.TwoLetterISOLanguageName == "ko")
            {
                try
                {
                    var korean = CodePagesEncodingProvider.Instance.GetEncoding(949,
                        EncoderFallback.ExceptionFallback, DecoderFallback.ExceptionFallback)?.GetString(bytes);
                    if (korean != null && Regex.IsMatch(korean, "[가-힣]") && !Regex.IsMatch(korean, @"[\x80-\x9f]")) return korean;
                }
                catch (DecoderFallbackException) { }
            }
            return Encoding.UTF8.GetString(bytes);
        }
    }

    public string Diagnostic { get { lock (gate) return diagnostic; } }
    public void Add(string line) { lock (gate) diagnostic = (diagnostic + line).Tail(6000); }
    public void Write(string text, string stream = "stdout") => turn.OnOutput?.Invoke(Obj(new { stream, text }));

    public async Task Errors(OwnedProcess process, CancellationToken ct)
    {
        using var lines = new StreamReader(process.Child.StandardError.BaseStream, Encoding.Latin1, false, leaveOpen: true);
        bool key = false;
        try
        {
            while (await lines.ReadLineAsync(ct) is { } value)
            {
                string raw = Decode(value);
                var line = CliOutput.Plain(raw);
                if (!key)
                {
                    Add(raw + "\n");
                    Write(line, "stderr");
                }
                if (Regex.IsMatch(line, @"-----BEGIN [^-\n]*PRIVATE KEY-----")) key = true;
                if (Regex.IsMatch(line, @"-----END [^-\n]*PRIVATE KEY-----")) key = false;
            }
        }
        catch { process.Stop(); throw; }
    }

    public void Codex(string type, JObject? item, bool done)
    {
        if (turn.OnOutput == null || item == null) return;
        if (item.Text("type") is "commandExecution" or "command_execution")
        {
            if (!done) { Write(type + "\n" + item.Str("command")); return; }
            var code = item["exitCode"].Missing() ? item["exit_code"] : item["exitCode"];
            string?[] fields = [type, item.Text("command"), item.Text("aggregatedOutput") ?? item.Text("aggregated_output"),
                code?.Type == JTokenType.Integer ? "exit " + code : null];
            Write(string.Join('\n', fields.Where(s => !string.IsNullOrEmpty(s))));
        }
        else if (done && item.Text("type") is "agentMessage" or "agent_message" && item.Text("text") is string answer)
        {
            if (answer.TrimStart().StartsWith('{') && TryParse(answer) is JObject parsed && parsed.Text("status") != null)
                answer = parsed.Str("text", answer);
            Write(answer);
        }
    }

    public void Claude(JObject message)
    {
        bool child = message.Flag("parent_tool_use_id");
        if (turn.OnOutput == null || message.Flag("isReplay") || message.Flag("agent_id") && !child) return;
        string type = message.Str("type");
        foreach (var block in message.Child("message").Rows("content"))
        {
            if (type == "assistant")
            {
                if (!child && block.Text("type") == "text" && block.Text("text") is { } text) Write(text);
                if (block.Text("type") != "tool_use" || block.Text("name") is not { } tool || tool is "StructuredOutput" or "SubagentHandback") continue;
                if (tool == "Bash" && block.Child("input").Text("command") is { } command)
                {
                    if (block.Text("id") is { } id) shell.Add(id);
                    Write(tool + "\n" + command);
                }
                else Write(tool);
            }
            else if (type == "user" && block.Text("type") == "tool_result" && shell.Remove(block.Str("tool_use_id")))
            {
                var output = block.Text("content") ?? string.Join('\n', block.Rows("content")
                    .Where(p => p.Text("type") == "text").Select(p => p.Text("text")).OfType<string>());
                if (output != "") Write(output);
            }
        }
        if (type == "result" && (message.Child("structured_output").Text("text") ?? message.Text("result")) is string result) Write(result);
    }
}
