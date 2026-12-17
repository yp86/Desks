using System.Net.Sockets;
using Desks;
using Microsoft.AspNetCore.Http;
using Newtonsoft.Json.Linq;
using static Desks.Documents;

internal sealed partial class ServiceFixture
{
    internal sealed partial class Job
    {
        private async Task<object> BindPorts()
        {
            var ports = new Queue<int>(data.ArrayOf("ports").Values<int>());
            var closed = new List<int>();
            Task<(int, int)> Open()
            {
                int port = ports.Dequeue();
                if (port < 0) throw new IOException("EADDRINUSE");
                return Task.FromResult((port, port));
            }
            int? port = null;
            string? error = null;
            try { port = await Loopback.Bind<int>(data.Int("requested"), Open, p => { closed.Add(p); return Task.CompletedTask; }); }
            catch (Exception e) when (e is IOException or DeskError) { error = e.Message; }
            return new { port, error, closed, remaining = ports.ToArray() };
        }

        private async Task<object> Drain()
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(10000);
            var token = timeout.Token;
            var active = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            await using var host = await Loopback.Listen(AppContext.BaseDirectory, 0, 1024, async context =>
            {
                active.SetResult();
                await release.Task.WaitAsync(token);
                await context.Response.WriteAsync("done", token);
            }, token);
            var uri = new Uri(host.Urls.Single());
            using var idle = new TcpClient();
            await idle.ConnectAsync(uri.Host, uri.Port, token);
            using var client = new HttpClient();
            var body = client.GetStringAsync(uri, token);
            await active.Task.WaitAsync(token);
            var stopping = host.StopAsync(token);
            int bytes;
            try { bytes = await idle.GetStream().ReadAsync(new byte[1], token); }
            finally { release.TrySetResult(); }
            await stopping;
            return new { idle = bytes, body = await body };
        }

        private async Task<object> Owned()
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(15000);
            string group = data.Str("group");
            bool exited;
            int requests;
            var start = ProcessOutput.Start(data.Str("node"), ["-e", "console.log('ready');setInterval(()=>{},1000)"]);
            await using (var owned = new OwnedProcess(start, group))
            {
                if (await owned.Child.StandardOutput.ReadLineAsync(timeout.Token) != "ready") throw new IOException("Child not ready");
                owned.Stop();
                owned.Stop();
                await owned.Child.WaitForExitAsync(timeout.Token);
                owned.Stop();
                exited = owned.Child.HasExited;
                requests = Directory.GetFiles(group, "*.stop").Length;
            }
            return new { exited, requests, remaining = Directory.GetFiles(group) };
        }
    }
}
