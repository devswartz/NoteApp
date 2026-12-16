using Uno.UI.Hosting;

namespace Spike.UnoHead;

public static class Program
{
    [STAThread]
    public static int Main(string[] args)
    {
        var host = UnoPlatformHostBuilder.Create()
            .App(() => new App())
            .UseX11()
            .Build();
        host.Run();
        return 0;
    }
}
