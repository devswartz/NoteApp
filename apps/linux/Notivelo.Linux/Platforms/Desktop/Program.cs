using Uno.UI.Hosting;

namespace Notivelo.Linux;

internal static class Program
{
    [STAThread]
    public static void Main(string[] args)
    {
        Fonts.Configure();   // before anything asks fontconfig for a typeface
        LinuxLog.Write("START", $"Notivelo for Linux, {System.Runtime.InteropServices.RuntimeInformation.OSDescription}, .NET {Environment.Version}, source={Environment.GetEnvironmentVariable("NOTIVELO_SOURCE") ?? "core"}");
        var host = UnoPlatformHostBuilder.Create()
            .App(() => new Notivelo.Windows.App())
            .UseX11()
            .Build();
        host.Run();
    }
}
