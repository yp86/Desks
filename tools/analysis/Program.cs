using System.Text.Json;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

// Resolve the same partial types and extension methods as the product. Refer to
// framework and package assemblies only; Desks itself is the source under test.
var files = JsonSerializer.Deserialize<string[]>(Console.In.ReadToEnd())!;
var sources = files.Select(file => CSharpSyntaxTree.ParseText(File.ReadAllText(file), path: file)).ToList();
string[] imports = [
    "System", "System.Collections.Generic", "System.IO", "System.Linq", "System.Net.Http", "System.Net.Http.Json",
    "System.Threading", "System.Threading.Tasks", "Microsoft.AspNetCore.Builder", "Microsoft.AspNetCore.Hosting",
    "Microsoft.AspNetCore.Http", "Microsoft.AspNetCore.Routing", "Microsoft.Extensions.Configuration",
    "Microsoft.Extensions.DependencyInjection", "Microsoft.Extensions.Hosting", "Microsoft.Extensions.Logging"
];
var globals = CSharpSyntaxTree.ParseText(string.Join('\n', imports.Select(ns => $"global using {ns};")));
var references = ((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!).Split(Path.PathSeparator)
    .Where(path => !Path.GetFileName(path).StartsWith("Desks.", StringComparison.OrdinalIgnoreCase))
    .Select(path => MetadataReference.CreateFromFile(path));
var compilation = CSharpCompilation.Create("Desks.Analysis.Target", sources.Append(globals), references,
    new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, nullableContextOptions: NullableContextOptions.Enable));
// GeneratedRegex partial method bodies are supplied in the normal dotnet build.
// This pass intentionally indexes source files only.
var errors = compilation.GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error && d.Id != "CS8795").Take(5).ToList();
if (errors.Count != 0) throw new InvalidDataException(string.Join("\n", errors));

var edges = new Dictionary<string, SortedSet<string>>();
var effects = new Dictionary<string, SortedSet<string>>();
var regions = new Dictionary<string, List<int[]>>();
var commands = new SortedSet<string>(StringComparer.Ordinal);
var queries = new SortedSet<string>(StringComparer.Ordinal);
var comparer = SymbolEqualityComparer.Default;
var calls = new Dictionary<ISymbol, HashSet<ISymbol>>(comparer);
var external = new Dictionary<ISymbol, SortedSet<string>>(comparer);
var members = new Dictionary<string, List<ISymbol>>();

foreach (var tree in sources)
{
    string file = tree.FilePath;
    var links = edges[file] = new(StringComparer.Ordinal);
    var declared = members[file] = [];
    var spans = regions[file] = [];
    var model = compilation.GetSemanticModel(tree);
    // Read actual dispatcher labels, including "a" or "b" cases, without
    // matching strings inside a handler, a comment, or a nested switch.
    foreach (var method in tree.GetRoot().DescendantNodes().OfType<MethodDeclarationSyntax>())
    {
        if (method.Parent is not ClassDeclarationSyntax type) continue;
        var name = (type.Identifier.ValueText, method.Identifier.ValueText);
        if (name is ("Server" or "ExternalRequests", "Command"))
            commands.UnionWith(DispatchLabels(method, "action"));
        if (name is ("Server", "Query"))
            queries.UnionWith(DispatchLabels(method, "route"));
    }
    var owners = new Dictionary<SyntaxNode, ISymbol?>();
    foreach (var node in tree.GetRoot().DescendantNodes())
    {
        if (node is BaseMethodDeclarationSyntax or BasePropertyDeclarationSyntax or FieldDeclarationSyntax)
        {
            var span = node.GetLocation().GetLineSpan();
            spans.Add([span.StartLinePosition.Line + 1, span.EndLinePosition.Line + 1]);
        }
        if (node is not (SimpleNameSyntax or BaseObjectCreationExpressionSyntax or ConstructorInitializerSyntax)) continue;
        if (model.GetSymbolInfo(node).Symbol is not { } symbol ||
            symbol is ILocalSymbol or IParameterSymbol or INamespaceSymbol or ITypeParameterSymbol) continue;
        if (symbol is IMethodSymbol method) symbol = method.ReducedFrom ?? method;
        symbol = symbol.OriginalDefinition;
        var container = node.Ancestors().FirstOrDefault(n =>
            n is BaseMethodDeclarationSyntax or BasePropertyDeclarationSyntax or VariableDeclaratorSyntax { Parent.Parent: FieldDeclarationSyntax });
        if (container == null) continue;
        if (!owners.TryGetValue(container, out var owner))
            owners[container] = owner = model.GetDeclaredSymbol(container);
        if (owner is INamespaceSymbol or null) continue;
        owner = owner.OriginalDefinition;
        if (!calls.ContainsKey(owner))
        {
            calls[owner] = new(comparer);
            declared.Add(owner);
        }

        if (symbol.Locations.FirstOrDefault()?.SourceTree is { } target)
        {
            // Naming a partial type does not make a dependency on all its parts.
            if (symbol is INamedTypeSymbol && symbol.DeclaringSyntaxReferences.Length > 1) continue;
            if (file != target.FilePath && target.FilePath.Length != 0) links.Add(target.FilePath);
            calls[owner].Add(symbol);
        }
        else if (Effect(symbol) is { } effect)
        {
            if (!external.TryGetValue(owner, out var used)) external[owner] = used = new(StringComparer.Ordinal);
            used.Add(effect);
        }
    }
}

// A policy may use the pure JSON helpers in the same file as Now(). Follow
// referenced members, not every method in the declaring file, for this check.
foreach (var (file, declared) in members)
{
    var used = effects[file] = new(StringComparer.Ordinal);
    var seen = new HashSet<ISymbol>(comparer);
    var pending = new Stack<ISymbol>(declared);
    while (pending.TryPop(out var member))
    {
        if (!seen.Add(member)) continue;
        if (external.TryGetValue(member, out var found)) used.UnionWith(found);
        if (calls.TryGetValue(member, out var deps))
            foreach (var other in deps) pending.Push(other);
    }
}
object Constant(string type, string field) => compilation.GetTypeByMetadataName("Desks." + type)
    ?.GetMembers(field).OfType<IFieldSymbol>().SingleOrDefault()?.ConstantValue
    ?? throw new InvalidDataException(type + "." + field);

var settings = new
{
    protocol = Constant("Server", "Protocol"),
    defaultPort = Constant("Server", "DefaultPort"),
    localMcpName = Constant("Arguments", "LocalMcp")
};
Console.WriteLine(JsonSerializer.Serialize(new { edges, effects, regions, commands, queries, settings }));

static IEnumerable<string> DispatchLabels(MethodDeclarationSyntax method, string parameter)
{
    foreach (var node in method.DescendantNodes())
    {
        IEnumerable<SyntaxNode> labels = node switch
        {
            SwitchStatementSyntax statement when statement.Expression is IdentifierNameSyntax id && id.Identifier.ValueText == parameter
                => statement.Sections.SelectMany(section => section.Labels),
            SwitchExpressionSyntax expression when expression.GoverningExpression is IdentifierNameSyntax id && id.Identifier.ValueText == parameter
                => expression.Arms.Select(arm => arm.Pattern),
            _ => []
        };
        foreach (var label in labels)
        foreach (var value in label.DescendantNodesAndSelf().OfType<LiteralExpressionSyntax>())
            if (value.IsKind(SyntaxKind.StringLiteralExpression)) yield return value.Token.ValueText;
    }
}

static string? Effect(ISymbol symbol)
{
    string? name = symbol.ContainingType?.ToDisplayString();
    return name switch
    {
        "System.IO.File" or "System.IO.Directory" or "System.IO.FileInfo" or "System.IO.DirectoryInfo" or
        "System.IO.FileStream" or "System.Diagnostics.Process" or "System.Net.Http.HttpClient" or
        "System.Environment" or "System.Random" or "Microsoft.Data.Sqlite.SqliteConnection" => name,
        "System.DateTime" or "System.DateTimeOffset" when symbol.Name is "Now" or "UtcNow" or "Today" => name + "." + symbol.Name,
        "System.Guid" when symbol.Name == "NewGuid" => "Guid.NewGuid",
        _ => null
    };
}
