using System.Diagnostics;
using Microsoft.UI.Input;
using Microsoft.UI.Xaml.Controls;
using Notivelo.Windows.Text;
using Windows.ApplicationModel.DataTransfer;
using Windows.Storage;

// Linux versions of the same-named Windows-only types (docs/rewrite/status/notes/linux-uno-seams.md, "Same-named Windows-only types").
// Each has the namespace, name and members shared code uses; the Windows file is apps/windows/Notivelo.Windows/Platform/Windows/<Name>.Windows.cs.

namespace Notivelo.Windows.Controls
{
    /// <summary>Linux: the system hand cursor for both states (the Windows app draws its own open/closed hand from an SVG through Win32).</summary>
    internal static class GrabCursors
    {
        public static InputCursor Open(double scale = 1) => InputSystemCursor.Create(InputSystemCursorShape.Hand);
        public static InputCursor Closed(double scale = 1) => InputSystemCursor.Create(InputSystemCursorShape.SizeAll);
    }

    /// <summary>A Button whose pointer cursor can be set (ProtectedCursor is protected). Same as the Windows one.</summary>
    internal sealed class CursorButton : Button
    {
        public InputCursor? Cursor { set { try { ProtectedCursor = value; } catch (Exception) { } } }

        /// <summary>The XamlRoot's rasterization scale (1 before the button is shown).</summary>
        public double Scale => XamlRoot?.RasterizationScale ?? 1;
    }

    /// <summary>A file chosen, dropped or pasted: its name, size (when known) and a way to read it (read only when it is uploaded).</summary>
    internal sealed record PickedFile(string Name, long Size, Func<Task<byte[]>> Read);

    /// <summary>Linux: file dialogs through <c>zenity</c> (GTK; KDE has it too as a package) or <c>kdialog</c>, opening files with <c>xdg-open</c>.
    /// The test hooks are the Windows ones (NOTIVELO_TEST_PICK, NOTIVELO_TEST_SAVE, NOTIVELO_TEST_NOLAUNCH, NV_BDD_PICKS).
    /// No dialog tool installed: the dialog counts as cancelled (logged).</summary>
    internal static class MediaPicker
    {
        private static bool TestMode =>
            Environment.GetEnvironmentVariable("NOTIVELO_SOURCE") is { } s && s.Equals("offline", StringComparison.OrdinalIgnoreCase);

        private static List<PickedFile> BddPick() =>
            Data.BddHooks.NextPick() is { } p && File.Exists(p) ? new List<PickedFile> { FromPath(p) } : new List<PickedFile>();

        private static List<PickedFile>? TestPick()
        {
            if (!TestMode || Environment.GetEnvironmentVariable("NOTIVELO_TEST_PICK") is not { Length: > 0 } hook) return null;
            return hook.Split('|', StringSplitOptions.RemoveEmptyEntries).Where(File.Exists).Select(FromPath).ToList();
        }

        public static PickedFile FromPath(string path) =>
            new(Path.GetFileName(path), new FileInfo(path).Length, () => File.ReadAllBytesAsync(path));

        public static async Task<PickedFile> FromStorageFile(StorageFile f)
        {
            if (!string.IsNullOrEmpty(f.Path) && File.Exists(f.Path)) return FromPath(f.Path);
            return new PickedFile(f.Name, -1, async () =>
            {
                using var s = await f.OpenStreamForReadAsync();
                using var ms = new MemoryStream();
                await s.CopyToAsync(ms);
                return ms.ToArray();
            });
        }

        /// <summary>Runs a dialog tool; its stdout lines (empty when cancelled or missing).</summary>
        private static async Task<string[]> Dialog(params string[][] candidates)
        {
            foreach (var args in candidates)
            {
                try
                {
                    var psi = new ProcessStartInfo(args[0]) { RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
                    foreach (var a in args.Skip(1)) psi.ArgumentList.Add(a);
                    using var p = Process.Start(psi);
                    if (p is null) continue;
                    var output = await p.StandardOutput.ReadToEndAsync();
                    await p.WaitForExitAsync();
                    return p.ExitCode == 0 ? output.Split('\n', StringSplitOptions.RemoveEmptyEntries) : Array.Empty<string>();
                }
                catch (System.ComponentModel.Win32Exception) { }   // not installed: try the next
            }
            Notivelo.Linux.LinuxLog.Write("PICK", "no file dialog (install zenity or kdialog)");
            return Array.Empty<string>();
        }

        private static async Task<List<PickedFile>> Open(string title, IEnumerable<string>? exts, bool multiple)
        {
            var zen = new List<string> { "zenity", "--file-selection", "--title=" + title, "--separator=\n" };
            if (multiple) zen.Add("--multiple");
            var kd = new List<string> { "kdialog", "--title", title, "--getopenfilename", Environment.GetFolderPath(Environment.SpecialFolder.UserProfile) };
            if (exts is not null)
            {
                var list = exts.Select(e => "*" + e).ToList();
                zen.Add("--file-filter=" + string.Join(' ', list));
                kd.Add(string.Join(' ', list));
            }
            if (multiple) kd.Add("--multiple");
            if (multiple) kd.Add("--separate-output");
            var paths = await Dialog(zen.ToArray(), kd.ToArray());
            return paths.Where(File.Exists).Select(FromPath).ToList();
        }

        public static async Task<List<PickedFile>> PickAsync(bool picture)
        {
            if (Data.BddHooks.On) return BddPick();
            if (TestPick() is { } t) return t;
            return await Open(picture ? "Insert pictures" : "Attach files", picture ? MediaRules.PictureExtensions : null, true);
        }

        public static async Task<List<PickedFile>> PickMarkdownAsync()
        {
            if (Data.BddHooks.On) return BddPick();
            if (TestPick() is { } t) return t;
            return await Open("Import Markdown", MarkdownImportRules.Extensions, true);
        }

        public static async Task<PickedFile?> PickPdfAsync()
        {
            if (Data.BddHooks.On) return BddPick().FirstOrDefault();
            if (TestPick() is { } t) return t.FirstOrDefault();
            return (await Open("Import PDF", new[] { ".pdf" }, false)).FirstOrDefault();
        }

        /// <summary>The files (or a bitmap, as image.png) in a clipboard or drag payload; see the Windows version for <paramref name="bitmapOnly"/>.</summary>
        public static async Task<List<PickedFile>> FromDataView(DataPackageView v, bool bitmapOnly)
        {
            var res = new List<PickedFile>();
            try
            {
                if (v.Contains(StandardDataFormats.StorageItems))
                {
                    foreach (var it in await v.GetStorageItemsAsync()) if (it is StorageFile f) res.Add(await FromStorageFile(f));
                    if (res.Count > 0) return res;
                }
                if (v.Contains(StandardDataFormats.Bitmap) && (!bitmapOnly || (!v.Contains(StandardDataFormats.Html) && !v.Contains(StandardDataFormats.Text))))
                {
                    var rs = await v.GetBitmapAsync();
                    using var s = (await rs.OpenReadAsync()).AsStreamForRead();
                    using var ms = new MemoryStream();
                    await s.CopyToAsync(ms);
                    var bytes = ms.ToArray();   // X11 clipboards hand pictures over as image/png
                    res.Add(new PickedFile("image.png", bytes.LongLength, () => Task.FromResult(bytes)));
                }
            }
            catch (Exception e) { Notivelo.Linux.LinuxLog.Write("PICK", "clipboard/drop " + e.Message); }
            return res;
        }

        public static async Task<bool> SaveAsync(string name, byte[] bytes)
        {
            name = MediaRules.SafeFileName(name);
            if (TestMode && Environment.GetEnvironmentVariable("NOTIVELO_TEST_SAVE") is { Length: > 0 } path)
            {
                await File.WriteAllBytesAsync(path, bytes);
                return true;
            }
            var downloads = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads", name);
            var chosen = (await Dialog(
                new[] { "zenity", "--file-selection", "--save", "--confirm-overwrite", "--title=Save as", "--filename=" + downloads },
                new[] { "kdialog", "--title", "Save as", "--getsavefilename", downloads })).FirstOrDefault();
            if (string.IsNullOrEmpty(chosen)) return false;
            await File.WriteAllBytesAsync(chosen, bytes);
            return true;
        }

        /// <summary>Write the file to a fresh temp folder and open it with its default app (<c>xdg-open</c>). Returns the path written.</summary>
        public static async Task<string> OpenAsync(string name, byte[] bytes)
        {
            var dir = Path.Combine(Path.GetTempPath(), "notivelo", Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(dir);
            var path = Path.Combine(dir, MediaRules.SafeFileName(name));
            await File.WriteAllBytesAsync(path, bytes);
            if (TestMode && Environment.GetEnvironmentVariable("NOTIVELO_TEST_NOLAUNCH") is not null) return path;
            try
            {
                var psi = new ProcessStartInfo("xdg-open") { UseShellExecute = false };
                psi.ArgumentList.Add(path);
                Process.Start(psi)?.Dispose();
            }
            catch (Exception e) { Notivelo.Linux.LinuxLog.Write("OPEN", e.Message); }
            return path;
        }
    }

    /// <summary>Linux: no spell checker yet (Hunspell/Enchant later); squiggles and suggestions are off, as when Windows has no checker for the language.</summary>
    internal static class SpellChecker
    {
        public static bool Available => false;
        public static bool IsMisspelled(string word) => false;
        public static List<string> Suggest(string word) => new();
        public static void Ignore(string word) { }
        public static void Add(string word) { }
        public static int Version { get; private set; }
    }
}

namespace Notivelo.Windows.Views
{
    /// <summary>Linux: the old Tauri app was never shipped for Linux, so there is nothing to rescue.</summary>
    internal static class TauriRescue
    {
        public static Task<IReadOnlyList<string>> RunAsync(Notivelo.Native.Core core, bool preview) => Task.FromResult<IReadOnlyList<string>>(Array.Empty<string>());
    }

#if NV_LINUX_SHELL   // these take the shell (ShellHost), which is linked with the shell
    /// <summary>Linux: printing and PDF export are not there yet (the Windows app prints through WebView2 + Windows.Graphics.Printing).</summary>
    internal static class PagePrint
    {
        public static Task PrintAsync(ShellHost host, PrintJob job) { Notivelo.Linux.LinuxLog.Write("PRINT", "not available on Linux yet"); return Task.CompletedTask; }
        public static Task ExportPdfAsync(ShellHost host, PrintJob job) { Notivelo.Linux.LinuxLog.Write("PRINT", "PDF export not available on Linux yet"); return Task.CompletedTask; }
        public static Task ShowViewAsync(ShellHost host, Microsoft.UI.Xaml.FrameworkElement content, string title, Microsoft.UI.Xaml.Media.Brush paper) => Task.CompletedTask;
    }

    /// <summary>Linux: importing a PDF as a printout page is not there yet (Windows renders the pages with Windows.Data.Pdf).</summary>
    internal static class PrintoutImport
    {
        public static string TitleFrom(string name) => PrintoutRules.TitleFrom(name);
        public static void ImportAsPage(ShellHost h, string? sectionId) => Notivelo.Linux.LinuxLog.Write("PRINT", "PDF import not available on Linux yet");
    }
#endif
}
