using System.Net;

namespace Desks;

internal static class Loopback
{
    private static readonly HashSet<int> BlockedPorts = [1719,1720,1723,2049,3659,4045,5060,5061,6000,6566,
        6665,6666,6667,6668,6669,6697,10080];

    // Explicit ports must fail on collision. For automatic allocation only,
    // release browser-blocked assignments before trying another loopback port.
    internal static async Task<T> Bind<T>(int requested, Func<Task<(T Host, int Port)>> open, Func<T, Task> close)
    {
        for (int i = 0; i < 32; i++)
        {
            var (host, port) = await open();
            if (requested != 0 || port >= 1024 && !BlockedPorts.Contains(port)) return host;
            await close(host);
        }
        throw new DeskError("로컬 HTTP 요청에 사용할 포트를 배정하지 못했어요.");
    }

    public static Task<WebApplication> Listen(string root, int port, long maxBody, RequestDelegate handle, CancellationToken ct)
    {
        async Task<(WebApplication, int)> Open()
        {
            var builder = WebApplication.CreateSlimBuilder(new WebApplicationOptions
            {
                Args = [], ContentRootPath = root, EnvironmentName = Environments.Production
            });
            builder.Logging.ClearProviders();
            builder.Configuration.Sources.Clear();
            builder.WebHost.ConfigureKestrel(options =>
            {
                options.AddServerHeader = false;
                options.Listen(IPAddress.Loopback, port);
                options.Limits.MaxRequestBodySize = maxBody;
            });
            var host = builder.Build();
            try
            {
                host.Run(handle);
                await host.StartAsync(ct);
                return (host, new Uri(host.Urls.Single()).Port);
            }
            catch
            {
                await host.DisposeAsync();
                throw;
            }
        }
        return Bind<WebApplication>(port, Open, async host =>
        {
            try { await host.StopAsync(ct); }
            finally { await host.DisposeAsync(); }
        });
    }
}
