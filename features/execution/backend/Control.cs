using System.Diagnostics;

namespace Desks;

internal sealed partial class WorkerPool
{
    private async Task ConfirmReceipt(Task receipt, string id, CancellationToken ct)
    {
        bool confirmed;
        try { await receipt.WaitAsync(ct); confirmed = true; }
        catch { confirmed = false; }
        lock (schedule.Gate)
        {
            if (schedule.Stopped) return; // Unconfirmed deliveries are recovered at next startup.
            store.Delivered(id, confirmed);
            events.Changed();
        }
    }

    public async Task<JObject> Supplement(JObject data)
    {
        Job? job;
        JObject item;
        lock (schedule.Gate)
        {
            job = Find(data.Str("runId"));
            item = store.Supplement(data);
            if (!item.Flag("duplicate") && item.Text("mode") == "replace") job?.Cancel();
        }
        if (item.Flag("duplicate"))
        {
            if (item.Text("status") is "unconfirmed" or "sending") throw new DeskError("기존 추가 지시의 전달 여부를 공책에서 확인해 주세요.");
            return item;
        }
        if (item.Text("mode") != "steer") return item;
        string id = item.Str("id");
        try
        {
            if (job?.Steer is not { } send || job.Stopping) throw new DeskError("현재 실행에 전달할 수 없어요.");
            var signal = job.Controller.Token;
            var files = new JArray(data.Strings("files").Select(key => store.Attachment(key, job.Desk)));
            var receipt = await send(data.Str("text"), files, item.Str("entryId"));
            if (receipt != null) _ = ConfirmReceipt(receipt, id, signal);
            else store.Delivered(id, true);
        }
        catch
        {
            store.Delivered(id, false);
            events.Changed();
            throw;
        }
        return item;
    }

    public JObject Resolve(JObject data)
    {
        if (store.RunPid(data.Str("runId")) is { Type: JTokenType.Integer } pid && (int)pid != 0)
        {
            bool alive;
            try
            {
                using var process = Process.GetProcessById((int)pid);
                alive = !process.HasExited;
            }
            catch (ArgumentException) { alive = false; }
            catch (Exception) { alive = true; }
            if (alive) throw new DeskError("기존 CLI 프로세스가 아직 실행 중이에요.");
        }
        return store.Resolve(data);
    }
}
