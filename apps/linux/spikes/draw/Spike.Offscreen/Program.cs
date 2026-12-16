using SkiaSharp;
using Spike.Draw;

var outDir = args.Length > 0 ? args[0] : "out";
Directory.CreateDirectory(outDir);
var cold = new Scene();
var scene = new Scene(cacheFonts: true);
var log = new System.Text.StringBuilder();
log.AppendLine("== default font mapper ==");
log.AppendLine(cold.Log.ToString());
log.AppendLine("== caching font mapper ==");
log.AppendLine(scene.Log.ToString());
foreach (var (name, click) in new[] { ("offscreen-scene.png", (SKPoint?)null), ("offscreen-scene-click.png", (SKPoint?)new SKPoint(300, 175)) })
{
    var st = new SceneState { CaretOn = true, Click = click };
    using var surf = SKSurface.Create(new SKImageInfo(1600, 1312));
    scene.Draw(surf.Canvas, 1600, 1312, st);
    using var data = surf.Snapshot().Encode(SKEncodedImageFormat.Png, 100);
    File.WriteAllBytes(Path.Combine(outDir, name), data.ToArray());
}
log.AppendLine(Bench.Run());
log.AppendLine("typeface for 'Segoe UI' -> " + SKTypeface.FromFamilyName("Segoe UI").FamilyName);
log.AppendLine("typeface for 'DejaVu Sans Mono' -> " + SKTypeface.FromFamilyName("DejaVu Sans Mono").FamilyName);
File.WriteAllText(Path.Combine(outDir, "offscreen-metrics.txt"), log.ToString());
Console.WriteLine(log);
