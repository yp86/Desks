// Transport test only. A candidate implementation receives the first document alone.
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

Console.InputEncoding = new UTF8Encoding(false);
Console.OutputEncoding = new UTF8Encoding(false);
var json = EnvelopeJson.Default;
var input = JsonSerializer.Deserialize(Console.ReadLine()!, json.Inputs)!;
var results = JsonSerializer.Deserialize(Console.ReadLine()!, json.Results)!;
Console.WriteLine(JsonSerializer.Serialize(input, json.Inputs));
// Callers must match results by ID even if a batch finishes out of order.
Array.Reverse(results.Cases);
Console.WriteLine(JsonSerializer.Serialize(results, json.Results));

record Batch<T>(int Version, T[] Cases);
record CaseInput(string Id, string Task, JsonElement Input);
record CaseOutput(string Id, JsonElement Result);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(Batch<CaseInput>), TypeInfoPropertyName = "Inputs")]
[JsonSerializable(typeof(Batch<CaseOutput>), TypeInfoPropertyName = "Results")]
internal partial class EnvelopeJson : JsonSerializerContext { }
