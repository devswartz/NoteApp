namespace Notivelo.Windows.Platform;

/// <summary>Windows: the graphics seam over Win2D.</summary>
public static partial class Gfx
{
    private static partial IGraphics CreateGraphics() => throw new NotImplementedException("Win2D graphics seam: in progress");
}
