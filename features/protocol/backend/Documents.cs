global using Newtonsoft.Json.Linq;
global using static Desks.Documents;
global using Desks.Files;
using Newtonsoft.Json;

namespace Desks;

// SQLite records and historical notebooks contain versioned, extensible JSON.
// Keep absence distinct from an explicit null. Never infer dates from text.
internal static class Documents
{
    public static JToken Parse(string text)
    {
        using var reader = new JsonTextReader(new StringReader(text))
            { DateParseHandling = DateParseHandling.None, MaxDepth = 128 };
        var token = JToken.Load(reader);
        if (reader.Read()) throw new JsonReaderException("잘못된 JSON 형식이에요.");
        return token;
    }

    public static JObject ParseObject(string text) =>
        Parse(text) as JObject ?? throw new JsonReaderException("요청 형식을 확인해 주세요.");

    public static JToken? TryParse(string? text)
    {
        if (string.IsNullOrEmpty(text)) return null;
        try { return Parse(text); }
        catch (JsonException) { return null; }
    }

    public static string Json(object? value) => JsonConvert.SerializeObject(value, Formatting.None);
    public static JObject Obj(object value) => value is JObject obj ? (JObject)obj.DeepClone() : JObject.FromObject(value);
    public static JToken Token(object? value) => value is null ? JValue.CreateNull() : value as JToken ?? JToken.FromObject(value);
    public static bool Missing(this JToken? value) => value is null || value.Type is JTokenType.Null or JTokenType.Undefined;
    public static string? StringValue(this JToken? value) => value?.Type == JTokenType.String ? (string?)value : null;
    public static string? Text(this JToken? obj, string key) => (obj as JObject)?[key].StringValue();
    public static string Str(this JToken? obj, string key, string fallback = "") => obj.Text(key) ?? fallback;
    public static JObject? Child(this JToken? obj, string key) => (obj as JObject)?[key] as JObject;
    public static JArray ArrayOf(this JToken? obj, string key) => (obj as JObject)?[key] as JArray ?? [];
    public static IEnumerable<JObject> Rows(this JToken? obj, string key) => obj.ArrayOf(key).OfType<JObject>();
    public static bool Flag(this JToken? obj, string key) => Truth((obj as JObject)?[key]);
    public static bool Truth(JToken? v) => v?.Type switch
    {
        null or JTokenType.Null or JTokenType.Undefined => false,
        JTokenType.Boolean => (bool)v,
        JTokenType.Integer or JTokenType.Float => (double)v != 0,
        JTokenType.String => ((string?)v)?.Length > 0,
        _ => true
    };

    public static long Long(this JToken? obj, string key, long fallback = 0) =>
        (obj as JObject)?[key] is { Type: JTokenType.Integer } number && long.TryParse(number.ToString(), out var n) ? n : fallback;
    public static int Int(this JToken? obj, string key, int fallback = 0) =>
        obj.Long(key, fallback) is >= int.MinValue and <= int.MaxValue and var n ? (int)n : fallback;
    public static double Number(this JToken? obj, string key, double fallback = 0) =>
        (obj as JObject)?[key] is { Type: JTokenType.Integer or JTokenType.Float } n ? (double)n : fallback;
    public static bool Equal(JToken? a, JToken? b) => JToken.DeepEquals(a, b);
    public static bool Same(JToken? a, JToken? b) => a.Missing() ? b.Missing() : Equal(a, b);

    public static JObject Assign(this JObject obj, object additions)
    {
        foreach (var field in (additions as JObject ?? Obj(additions)).Properties()) obj[field.Name] = field.Value;
        return obj;
    }
    public static JObject With(this JObject obj, object additions) => Obj(obj).Assign(additions);
    public static JObject Pick(this JObject obj, params string[] names)
    {
        var result = new JObject();
        foreach (string key in names) if (obj.TryGetValue(key, out var value)) result[key] = value;
        return result;
    }

    public static IEnumerable<string> Strings(this JToken? obj, string key) =>
        obj.ArrayOf(key).Select(t => t.StringValue()).OfType<string>();
    public static JObject At(this JToken? obj, string key, int index) =>
        obj.ArrayOf(key).ElementAtOrDefault(index) as JObject ?? new JObject();
    public static string Tail(this string text, int length) => text.Length <= length ? text : text[^length..];
    public static string Clip(this string text, int length) => text.Length <= length ? text : text[..length];
    public static string Uid() => Guid.NewGuid().ToString();
    public static string Iso(DateTimeOffset time) => time.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", System.Globalization.CultureInfo.InvariantCulture);
    public static string Now() => Iso(DateTimeOffset.UtcNow);
    public static long Milliseconds() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
}
