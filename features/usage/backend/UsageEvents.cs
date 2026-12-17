namespace Desks;

internal sealed partial class WorkerPool
{
    internal static Action<JObject> Recorder(string id, string stage, string? step, string? kind, Job? job,
        Action<string, string?, string, JObject> record, Action<string> changed)
    {
        bool warned = false;
        return usage =>
        {
            if (job != null) job.Model = usage.Text("status") == "running" ? usage.Str("model") : null;
            try { record(id, step, stage, usage.With(new { modelKind = kind })); }
            catch (Exception e)
            {
                if (!warned) Console.Error.WriteLine("CLI 사용량을 기록할 수 없어요. " + e.Message);
                warned = true;
                return;
            }
            if (stage != "design.blind") changed(id);
        };
    }
}
