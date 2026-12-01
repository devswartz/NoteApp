namespace Notivelo.Windows.Text;

/// <summary>How tight the ribbon's buttons sit. The web (toolbar.css, <c>.ribbon.has-context</c>) tightens them while the contextual Table group shows:
/// min 32 / padding 5 below 1440, 28 / 3 below 1280, 21 / 1 (block button 64) at 1023 and below. Windows adds buttons the web lacks (Table tools, Templates,
/// Full width, Draw), so it also steps tighter whenever the ribbon would not fit in one row.</summary>
public enum RibbonTight { None, Snug, Tight, Tightest }

/// <summary>A ribbon button as far as its width goes: the block-type button, a colour-bar icon, a menu chevron, a word (shown only in the full ribbon).</summary>
public sealed record RibbonShape(bool Block, bool Bar, bool Menu, string? Word);

/// <summary>A ribbon group: its buttons, and whether it is the contextual (Table) group.</summary>
public sealed record RibbonGroupShape(IReadOnlyList<RibbonShape> Items, bool Context);

/// <summary>Sizes of one button at a tightness: minimum width, side padding, icon size, block-type button width.</summary>
public readonly record struct RibbonSizing(double MinWidth, double Pad, double Icon, double Block, double Height);

public static class RibbonRules
{
    /// <summary>Button sizes for the ribbon mode (full / compact / smallest) and tightness.</summary>
    public static RibbonSizing Sizing(bool small, RibbonTight t)
    {
        var s = small ? new RibbonSizing(25, 3, 16, 84, 30) : new RibbonSizing(36, 8, 18, 124, 36);
        return t switch
        {
            RibbonTight.Snug => s with { MinWidth = Math.Min(s.MinWidth, 32), Pad = Math.Min(s.Pad, 5) },
            RibbonTight.Tight => s with { MinWidth = Math.Min(s.MinWidth, 28), Pad = Math.Min(s.Pad, 3) },
            RibbonTight.Tightest => s with { MinWidth = 21, Pad = 1, Icon = 16, Block = 64 },
            _ => s,
        };
    }

    /// <summary>The web's step for a ribbon with a contextual group at this window width (none without one).</summary>
    public static RibbonTight ForContext(double width, bool context) =>
        !context ? RibbonTight.None : width <= 1023 ? RibbonTight.Tightest : width < 1280 ? RibbonTight.Tight : width < 1440 ? RibbonTight.Snug : RibbonTight.None;

    /// <summary>Whether a group's buttons show their words: only in the full ribbon, and while a contextual group shows, only that group's (below 1600, the web's rule) .</summary>
    public static bool Words(bool full, double width, bool anyContext, bool contextGroup) => full && (!anyContext || contextGroup || width >= 1600);

    /// <summary>About how wide the ribbon is at this tightness (left groups, separators, the right group and the collapse chevron, the paddings).</summary>
    public static double Estimate(IReadOnlyList<RibbonGroupShape> left, IReadOnlyList<RibbonShape> right, bool full, bool small, double width, RibbonTight t)
    {
        var s = Sizing(small, t);
        var gap = small ? 0 : 2;
        var anyContext = left.Any(g => g.Context);
        double Button(RibbonShape b, bool words)
        {
            if (b.Block) return s.Block + (small ? 2 : 4);
            var content = b.Bar ? 16 : s.Icon;
            var word = words && b.Word is not null;
            if (word) content += 6 + b.Word!.Length * 7.2;
            if (b.Menu) content += (b.Word is not null && !full ? 14 : 12) - (b.Word is not null ? 0 : 2);
            return Math.Max(s.MinWidth, content + 2 * s.Pad);
        }
        double Group(IReadOnlyList<RibbonShape> items, bool words) => items.Sum(b => Button(b, words)) + gap * Math.Max(0, items.Count - 1);
        var total = full ? 22.0 : small ? 10.0 : 22.0;                                   // ribbon padding
        for (var i = 0; i < left.Count; i++)
        {
            if (i > 0) total += full ? 13 : 11;                                          // separators
            total += Group(left[i].Items, Words(full, width, anyContext, left[i].Context));
            if (left[i].Context) total += t == RibbonTight.Tightest ? 4 : 8;             // the tinted group's padding
        }
        if (right.Count > 0) total += 8 + Group(right, Words(full, width, anyContext, false));
        total += 28 + (small ? 2 : 8);                                                   // collapse chevron
        return total;
    }

    /// <summary>The tightness to use: the web's step for the contextual group, or tighter while the ribbon would not fit the width (Tightest at worst; then the end is cut off).</summary>
    public static RibbonTight Fit(IReadOnlyList<RibbonGroupShape> left, IReadOnlyList<RibbonShape> right, bool full, bool small, double width)
    {
        if (width <= 0) return RibbonTight.None;   // not laid out yet
        var t = ForContext(width, left.Any(g => g.Context));
        while (t < RibbonTight.Tightest && Estimate(left, right, full, small, width, t) > width) t++;
        return t;
    }
}
