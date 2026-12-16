using SkiaSharp;
using Spike.Draw;

var outDir = args.Length > 0 ? args[0] : "out";
Directory.CreateDirectory(outDir);
var scene = new Scene();
var log = new System.Text.StringBuilder(scene.Log.ToString());
foreach (var (name, caretOn, click) in new[] { ("offscreen-scene.png", true, (SKPoint?)null), ("offscreen-scene-click.png", true, (SKPoint?)new SKPoint(300, 175)) })
{
    var st = new SceneState { CaretOn = caretOn, Click = click };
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
