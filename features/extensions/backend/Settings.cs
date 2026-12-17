namespace Desks;

internal sealed partial class Store
{
    public List<JObject> Extensions(string scope = "")
    {
        if (scope != "") Project(scope);
        return All("""
            SELECT e.*,c.status,c.checkedAt FROM requiredExtensions e LEFT JOIN extensionChecks c
              ON c.itemId=e.id AND c.scope=? ORDER BY e.provider,e.kind,e.name COLLATE NOCASE
            """, scope);
    }

    public JObject ExtensionState(string scope = "") => Read(() =>
    {
        var items = Extensions(scope);
        var row = One("SELECT checkedAt,inventory FROM extensionInventories WHERE scope=?", scope);
        return Obj(new { items, checkedAt = row.Text("checkedAt"), inventory = TryParse(row.Text("inventory")) });
    });

    public string AddExtension(JObject data)
    {
        if (!Provider(data.Text("provider")) || data.Text("kind") is not ("skill" or "plugin")) throw new DeskError("AI와 종류를 확인해 주세요.");
        string identifier = Required(data.Text("identifier"), "식별자", 256);
        string name = data.Flag("name") ? Required(data.Text("name"), "표시 이름", 256) : identifier;
        if (data.ContainsKey("source") && data.Text("source") is null or { Length: > 2048 }) throw new DeskError("설치 출처 주소를 확인해 주세요.");
        string source = data.Str("source").Trim();
        if (source != "" && !(Uri.TryCreate(source, UriKind.Absolute, out var uri) && uri.Scheme is "https" or "http"))
            throw new DeskError("설치 출처는 웹 주소로 입력해 주세요.");
        string id = Uid();
        if (Exec("INSERT INTO requiredExtensions VALUES(?,?,?,?,?,?) ON CONFLICT(provider,kind,identifier) DO NOTHING",
            id, data["provider"], data["kind"], identifier, name, source) == 0) throw new DeskError("이미 목록에 등록한 항목이에요.");
        return id;
    }

    public void RemoveExtension(JObject data) => Exec("DELETE FROM requiredExtensions WHERE id=?", data["id"]);

    public void SaveExtensionChecks(string scope, JObject inventory) => Tx(() =>
    {
        string checkedAt = Now();
        var state = ExtensionState(scope);
        var saved = new JObject();
        foreach (var provider in inventory.Properties())
        {
            var groups = new JObject();
            saved[provider.Name] = groups;
            foreach (var field in ((JObject)provider.Value).Properties())
            {
                var group = (JObject)field.Value;
                var prior = state.Child("inventory").Child(provider.Name).Child(field.Name);
                bool keep = !group.Flag("complete") && prior.Flag("listAt");
                groups[field.Name] = group.With(new
                {
                    names = keep ? prior.ArrayOf("names") : group.ArrayOf("names"),
                    listAt = keep ? prior.Text("listAt") : group.Flag("complete") || group.ArrayOf("names").Count > 0 ? checkedAt : null,
                    keptPrevious = keep
                });
            }
        }
        Exec("""
            INSERT INTO extensionInventories(scope,checkedAt,inventory) VALUES(?,?,?)
              ON CONFLICT(scope) DO UPDATE SET checkedAt=excluded.checkedAt,inventory=excluded.inventory
            """, scope, checkedAt, Json(saved));
        foreach (var item in state.Rows("items"))
        {
            var group = inventory.Child(item.Str("provider")).Child(item.Str("kind"));
            string status = group.Strings("names").Contains(item.Str("identifier")) ? "found" : group.Flag("complete") ? "missing" : "unknown";
            Exec("""
                INSERT INTO extensionChecks(itemId,scope,status,checkedAt)
                  SELECT id,?,?,? FROM requiredExtensions WHERE id=?
                  ON CONFLICT(itemId,scope) DO UPDATE SET status=excluded.status,checkedAt=excluded.checkedAt
                """, scope, status, checkedAt, item["id"]);
        }
    });
}
