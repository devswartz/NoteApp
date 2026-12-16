using System.Diagnostics;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;

namespace ImeSpike;

/// <summary>Every input event, one line each, to $SPIKE_LOG (default /tmp/ime-spike-events.log) and stdout.
/// Format: "&lt;ms&gt; &lt;KIND&gt; &lt;detail&gt;". STATE lines carry JSON so CI can parse the model.</summary>
internal static class EventLog
{
    private static readonly object Gate = new();
    private static readonly Stopwatch Clock = Stopwatch.StartNew();
    private static StreamWriter? _writer;

    public static readonly JsonSerializerOptions Json = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    public static void Init()
    {
        var path = Environment.GetEnvironmentVariable("SPIKE_LOG") ?? Path.Combine(Path.GetTempPath(), "ime-spike-events.log");
        _writer = new StreamWriter(path, append: false, new UTF8Encoding(false)) { AutoFlush = true };
        Write("START", $"pid={Environment.ProcessId} log={path} UNO_IM_MODULE={Env("UNO_IM_MODULE")} GTK_IM_MODULE={Env("GTK_IM_MODULE")} XMODIFIERS={Env("XMODIFIERS")} DISPLAY={Env("DISPLAY")}");
    }

    private static string Env(string name) => Environment.GetEnvironmentVariable(name) ?? "";

    public static void Write(string kind, string detail)
    {
        var line = $"{Clock.ElapsedMilliseconds,7} {kind} {detail}";
        lock (Gate)
        {
            _writer?.WriteLine(line);
        }
        Console.WriteLine("[spike] " + line);
    }

    public static void WriteJson(string kind, object value) => Write(kind, JsonSerializer.Serialize(value, Json));

    /// <summary>Quote a string for a log line (JSON string escaping, non-ASCII kept readable).</summary>
    public static string Q(string? s) => s is null ? "null" : JsonSerializer.Serialize(s, Json);
}
