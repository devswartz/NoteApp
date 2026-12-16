using System.Runtime.InteropServices;

namespace Notivelo.Windows.Platform;

/// <summary>Windows: user32's double-click settings and UISettings' caret blink rate.</summary>
public static partial class InputSettings
{
    [DllImport("user32.dll")] private static extern uint GetDoubleClickTime();
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);

    public static partial uint DoubleClickTime() => GetDoubleClickTime();

    public static partial (int X, int Y) DoubleClickSize() => (GetSystemMetrics(36), GetSystemMetrics(37));   // SM_CXDOUBLECLK, SM_CYDOUBLECLK

    public static partial int CaretBlinkMs()
    {
        var ms = 530;
        try
        {
            var ui = new global::Windows.UI.ViewManagement.UISettings();
            var rate = ui.CaretBlinkRate;           // 0 (or the system's "never") means a solid caret
            ms = rate == 0 || rate > 10000 ? 0 : (int)rate;
        }
        catch { }
        return ms;
    }
}
