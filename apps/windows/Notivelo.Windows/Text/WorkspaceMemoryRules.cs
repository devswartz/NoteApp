using Notivelo.Native;
using Notebook = Notivelo.Windows.Data.Notebook;
using Section = Notivelo.Windows.Data.Section;

namespace Notivelo.Windows.Text;

public enum MemoryKind { Page, Section, Notebook }

/// <summary>A place in Notes: a page, a section opened on its own, or a notebook's own screen.</summary>
public sealed record MemoryPlace(MemoryKind Kind, string Id);

/// <summary>The place last visited in each workspace, per account, on this device (docs/design/remember-page-per-workspace.md; the web's wsMemory.ts). The rules and
/// the stored JSON are the core's (ws_memory.rs), the same on every platform; this file maps the Windows tree onto them. A link to a workspace alone opens the place
/// kept for it, and a page that is gone falls back to its section, then its notebook.</summary>
public static class WorkspaceMemoryRules
{
    /// <summary>The JSON to store after a visit (null: nothing changed, do not write).</summary>
    public static string? Record(string? json, string? user, string workspace, MemoryPlace at, string? section, string? notebook)
    {
        var path = at.Kind switch
        {
            MemoryKind.Page => NvCore.WsPagePath(workspace, at.Id),
            MemoryKind.Section => NvCore.WsNotesPath(workspace, at.Id, null),
            _ => NvCore.WsNotesPath(workspace, null, at.Id),
        };
        return NvCore.WsMemoryPatch(json ?? "", NvCore.WsMemoryKey(user, workspace), new WsMemory("notes", path, null, notebook, section));
    }

    public static IEnumerable<Section> Sections(Notebook nb)
    {
        IEnumerable<Section> Walk(Section s) => s.Children.SelectMany(Walk).Prepend(s);
        return nb.Sections.SelectMany(Walk);
    }

    /// <summary>Where Notes opens in a workspace: the place kept for it while it is still there, else that page's section, else its notebook; null when nothing
    /// is kept or all of it is gone.</summary>
    public static MemoryPlace? Open(string? json, string? user, string workspace, IEnumerable<Notebook> notebooks)
    {
        var mem = NvCore.WsMemoryLoad(json ?? "", NvCore.WsMemoryKey(user, workspace));
        if (mem is null) return null;
        var all = notebooks.ToList();
        var has = new WsExistence(all.SelectMany(OpeningRules.Pages).ToArray(), all.SelectMany(Sections).Select(s => s.Id).ToArray(), all.Select(n => n.Id).ToArray());
        switch (NvCore.WsMemoryResolveNotes(mem, workspace, has))
        {
            case NotesTarget.Section s: return new MemoryPlace(MemoryKind.Section, s.Id);
            case NotesTarget.Notebook n: return new MemoryPlace(MemoryKind.Notebook, n.Id);
            case NotesTarget.Path p:
                if (NvCore.WsPathPage(p.PathValue) is { } page) return new MemoryPlace(MemoryKind.Page, page);
                if (mem.Sec is { } sec && p.PathValue == NvCore.WsNotesPath(workspace, sec, null)) return new MemoryPlace(MemoryKind.Section, sec);
                if (mem.Nb is { } nb && p.PathValue == NvCore.WsNotesPath(workspace, null, nb)) return new MemoryPlace(MemoryKind.Notebook, nb);
                return null;
            default: return null;
        }
    }

    /// <summary>The page that was open is gone: the section it was in, else its notebook, in the workspace that kept it (null: none did, or those are gone too).</summary>
    public static MemoryPlace? Fallback(string? json, string? user, string gonePage, IEnumerable<(string Workspace, IReadOnlyList<Notebook> Notebooks)> workspaces)
    {
        foreach (var (ws, notebooks) in workspaces)
        {
            var mem = NvCore.WsMemoryLoad(json ?? "", NvCore.WsMemoryKey(user, ws));
            if (mem?.Notes is not { } path || NvCore.WsPathPage(path) != gonePage) continue;
            return Open(json, user, ws, notebooks) is { Kind: not MemoryKind.Page } to ? to : null;
        }
        return null;
    }

    /// <summary>The page a section opens to: the one last open in it, else its first; null for an empty section (it is shown on its own).</summary>
    public static string? SectionPage(Section s, string? last) => last is not null && s.Pages.Any(p => p.Id == last) ? last : s.Pages.FirstOrDefault()?.Id;
}
