using Microsoft.Data.Sqlite;
using System.Text.RegularExpressions;

namespace Desks;

// One connection, one synchronous critical section for every logical DB change.
// No network, model call or process wait spans a transaction.
internal sealed partial class Store : IDisposable
{
    private readonly SqliteConnection db;
    private readonly SqliteConnection owner;
    private readonly object gate = new();
    private bool disposed;
    public string DbPath { get; }
    public string WorkerRoot => DbPath + ".workers";
    public string BuildDir => DbPath + ".builds";

    private static SqliteConnection Open(string file, int timeout)
    {
        var connection = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = file, Pooling = false, DefaultTimeout = timeout, Mode = SqliteOpenMode.ReadWriteCreate
        }.ToString());
        try { connection.Open(); return connection; }
        catch { connection.Dispose(); throw; }
    }

    public Store(string filename, string? locale = null, bool claimOwnership = true)
    {
        bool memory = filename == ":memory:";
        DbPath = memory ? filename : Path.GetFullPath(filename);
        if (!memory) Directory.CreateDirectory(Path.GetDirectoryName(DbPath)!);
        owner = Open(memory || !claimOwnership ? ":memory:" : DbPath + ".owner", 1);
        try
        {
            using var claim = owner.CreateCommand();
            claim.CommandText = "BEGIN EXCLUSIVE";
            claim.ExecuteNonQuery();
        }
        catch
        {
            owner.Dispose();
            throw new DeskError("이 공책 데이터베이스를 사용하는 Desks가 이미 열려 있어요.");
        }
        try
        {
            db = Open(DbPath, 5);
            Migrate(locale);
        }
        catch
        {
            db?.Dispose();
            owner.Dispose();
            throw;
        }
    }

    public void Dispose()
    {
        lock (gate)
        {
            if (disposed) return;
            disposed = true;
            try { db.Dispose(); }
            finally { owner.Dispose(); }
        }
    }

    public T Read<T>(Func<T> action)
    {
        lock (gate)
        {
            ObjectDisposedException.ThrowIf(disposed, this);
            return action();
        }
    }

    private T Tx<T>(Func<T> action)
    {
        lock (gate)
        {
            Exec("BEGIN IMMEDIATE");
            try
            {
                T value = action();
                Exec("COMMIT");
                return value;
            }
            catch { Exec("ROLLBACK"); throw; }
        }
    }

    private void Tx(Action action) => Tx(() => { action(); return true; });

    // All statements come from application code. Number only unquoted placeholders.
    private static readonly Regex Parameter = new("""'(?:[^']|'')*'|"(?:[^"]|"")*"|\?""", RegexOptions.Compiled);
    private SqliteCommand Statement(string sql, object?[] args)
    {
        ObjectDisposedException.ThrowIf(disposed, this);
        int n = 0;
        var statement = args.Length == 0 ? sql :
            Parameter.Replace(sql, m => m.Value == "?" ? "$p" + n++ : m.Value);
        if (args.Length != n) throw new InvalidOperationException($"SQL 인수 개수 {args.Length}/{n}");
        var cmd = db.CreateCommand();
        cmd.CommandText = statement;
        for (int i = 0; i < args.Length; i++)
        {
            object? value = args[i] is JValue scalar ? scalar.Value : args[i];
            cmd.Parameters.AddWithValue("$p" + i, value ?? DBNull.Value);
        }
        return cmd;
    }

    private int Exec(string sql, params object?[] args)
    {
        lock (gate)
        {
            using var cmd = Statement(sql, args);
            return cmd.ExecuteNonQuery();
        }
    }

    private static JObject Row(SqliteDataReader reader)
    {
        var row = new JObject();
        for (int i = 0; i < reader.FieldCount; i++)
            row[reader.GetName(i)] = reader.IsDBNull(i) ? JValue.CreateNull() : new JValue(reader.GetValue(i));
        return row;
    }

    private JObject? One(string sql, params object?[] args)
    {
        lock (gate)
        {
            using var cmd = Statement(sql, args);
            using var reader = cmd.ExecuteReader();
            return reader.Read() ? Row(reader) : null;
        }
    }

    private List<JObject> All(string sql, params object?[] args)
    {
        lock (gate)
        {
            using var cmd = Statement(sql, args);
            using var reader = cmd.ExecuteReader();
            var rows = new List<JObject>();
            while (reader.Read()) rows.Add(Row(reader));
            return rows;
        }
    }

    private string? Setting(string name) => One("SELECT value FROM desksSettings WHERE name=?", name).Text("value");
    private void Set(string name, string value) => Exec("INSERT OR REPLACE INTO desksSettings(name,value) VALUES(?,?)", name, value);
    public string Language => Setting("language") ?? "en";
    private string Msg(string source, object? args = null) => Messages.Format(Language, source, args);
}
