namespace Notivelo.Windows.Text;

/// <summary>How a popup menu fits the window (PopupMenu.cs): it stays <see cref="Edge"/> px inside it, and one taller than the window is as tall as
/// the window allows, its rows scrolling (Android's MenuFit, the web's max-height + overflow on the menu).</summary>
public static class MenuFitRules
{
    /// <summary>The gap kept between the menu and the window's edges.</summary>
    public const double Edge = 8;

    /// <summary>The tallest a menu may be in a window <paramref name="window"/> px high; never negative.</summary>
    public static double MaxHeight(double window) => Math.Max(0, window - 2 * Edge);

    /// <summary>True when a menu <paramref name="menu"/> px tall doesn't fit the window whole, so its rows scroll.</summary>
    public static bool Scrolls(double menu, double window) => menu > MaxHeight(window);

    /// <summary>The menu's top: where it was asked to open (<paramref name="y"/>) when it fits under that, else moved up until its bottom is
    /// <see cref="Edge"/> px inside the window, never above the top edge's gap. A menu that scrolls fills the room from the top gap down.</summary>
    public static double Top(double y, double menu, double window)
    {
        if (Scrolls(menu, window)) return Edge;
        return y + menu > window - Edge ? Math.Max(Edge, window - menu - Edge) : y;
    }
}
