using Uno.UI.Hosting;

namespace ImeSpike;

internal class Program
{
    [STAThread]
    public static void Main(string[] args)
    {
        EventLog.Init();
        App.InitializeLogging();

        var host = UnoPlatformHostBuilder.Create()
            .App(() => new App())
            .UseX11()
            .Build();

        host.Run();
    }
}
