using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>The place kept per workspace: the core's ws_memory through the C# bindings, mapped onto the Windows tree.</summary>
public class WorkspaceMemoryRulesTests
{
    private static PageSummary P(string id) => new(id, id, 0);
    private static Section S(string id, params string[] pages) => new(id, id, "#000", pages.Select(P).ToList(), Array.Empty<Section>());
    private static Notebook N(string id, params Section[] sections) => new(id, id, "N", "#000", false, sections);

    private static readonly Notebook[] A = { N("nbA", S("s1", "p1", "p2"), S("s2", "p3")), N("nbB", S("s3")) };
    private static readonly Notebook[] B = { N("nbC", S("s4", "p9")) };

    private static string Visit(string? json, string ws, MemoryPlace at, string? sec, string? nb) => WorkspaceMemoryRules.Record(json, "u", ws, at, sec, nb)!;

    [Fact]
    public void EachWorkspaceKeepsItsOwnPage()
    {
        var json = Visit(null, "A", new(MemoryKind.Page, "p2"), "s1", "nbA");
        json = Visit(json, "B", new(MemoryKind.Page, "p9"), "s4", "nbC");
        Assert.Equal(new MemoryPlace(MemoryKind.Page, "p2"), WorkspaceMemoryRules.Open(json, "u", "A", A));
        Assert.Equal(new MemoryPlace(MemoryKind.Page, "p9"), WorkspaceMemoryRules.Open(json, "u", "B", B));
    }

    [Fact]
    public void NothingKeptOpensNothing()
    {
        Assert.Null(WorkspaceMemoryRules.Open(null, "u", "A", A));
        Assert.Null(WorkspaceMemoryRules.Open("not json", "u", "A", A));
        var json = Visit(null, "A", new(MemoryKind.Page, "p2"), "s1", "nbA");
        Assert.Null(WorkspaceMemoryRules.Open(json, "u", "B", B));
        Assert.Null(WorkspaceMemoryRules.Open(json, "someone else", "A", A));   // kept per account
    }

    [Fact]
    public void TheSamePlaceIsNotWrittenTwice()
    {
        var json = Visit(null, "A", new(MemoryKind.Page, "p2"), "s1", "nbA");
        Assert.Null(WorkspaceMemoryRules.Record(json, "u", "A", new(MemoryKind.Page, "p2"), "s1", "nbA"));
    }

    [Fact]
    public void AGonePageFallsBackToItsSectionThenItsNotebook()
    {
        var json = Visit(null, "A", new(MemoryKind.Page, "p2"), "s1", "nbA");
        Notebook[] noPage = { N("nbA", S("s1", "p1"), S("s2", "p3")) };
        Assert.Equal(new MemoryPlace(MemoryKind.Section, "s1"), WorkspaceMemoryRules.Open(json, "u", "A", noPage));
        Notebook[] noSection = { N("nbA", S("s2", "p3")) };
        Assert.Equal(new MemoryPlace(MemoryKind.Notebook, "nbA"), WorkspaceMemoryRules.Open(json, "u", "A", noSection));
        Assert.Null(WorkspaceMemoryRules.Open(json, "u", "A", B));
    }

    [Fact]
    public void ASectionOrNotebookOnItsOwnIsKept()
    {
        var json = Visit(null, "A", new(MemoryKind.Section, "s3"), "s3", "nbB");
        Assert.Equal(new MemoryPlace(MemoryKind.Section, "s3"), WorkspaceMemoryRules.Open(json, "u", "A", A));
        json = Visit(json, "A", new(MemoryKind.Notebook, "nbB"), null, "nbB");
        Assert.Equal(new MemoryPlace(MemoryKind.Notebook, "nbB"), WorkspaceMemoryRules.Open(json, "u", "A", A));
    }

    [Fact]
    public void AtStartUpAGoneLastPageOpensWhereItWas()
    {
        var json = Visit(null, "A", new(MemoryKind.Page, "p2"), "s1", "nbA");
        json = Visit(json, "B", new(MemoryKind.Page, "p9"), "s4", "nbC");
        Notebook[] noPage = { N("nbA", S("s1", "p1")) };
        var all = new (string, IReadOnlyList<Notebook>)[] { ("B", B), ("A", noPage) };
        Assert.Equal(new MemoryPlace(MemoryKind.Section, "s1"), WorkspaceMemoryRules.Fallback(json, "u", "p2", all));
        Assert.Null(WorkspaceMemoryRules.Fallback(json, "u", "unknown", all));
        // a newer place in that workspace is not a fallback for an older page
        json = Visit(json, "A", new(MemoryKind.Page, "p1"), "s1", "nbA");
        Assert.Null(WorkspaceMemoryRules.Fallback(json, "u", "p2", all));
    }

    [Fact]
    public void ASectionOpensItsLastPageElseItsFirst()
    {
        var s = S("s1", "p1", "p2");
        Assert.Equal("p2", WorkspaceMemoryRules.SectionPage(s, "p2"));
        Assert.Equal("p1", WorkspaceMemoryRules.SectionPage(s, "gone"));
        Assert.Equal("p1", WorkspaceMemoryRules.SectionPage(s, null));
        Assert.Null(WorkspaceMemoryRules.SectionPage(S("empty"), "p2"));
    }
}
