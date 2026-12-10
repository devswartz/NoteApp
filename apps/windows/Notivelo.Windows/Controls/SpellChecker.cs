using System.Globalization;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Controls;

// Windows' spell checker (spellcheck.h, Windows 8+); IIDs and vtable order checked against the SDK header.
[ComImport, Guid("8E018A9D-2415-4677-BF08-794EA61F94BB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface ISpellCheckerFactory
{
    [PreserveSig] int get_SupportedLanguages(out IEnumString value);
    [PreserveSig] int IsSupported([MarshalAs(UnmanagedType.LPWStr)] string languageTag, out int value);
    [PreserveSig] int CreateSpellChecker([MarshalAs(UnmanagedType.LPWStr)] string languageTag, out ISpellChecker value);
}

[ComImport, Guid("B6FD0B71-E2BC-4653-8D05-F197E412770B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface ISpellChecker
{
    [PreserveSig] int get_LanguageTag(out IntPtr value);
    [PreserveSig] int Check([MarshalAs(UnmanagedType.LPWStr)] string text, out IEnumSpellingError value);
    [PreserveSig] int Suggest([MarshalAs(UnmanagedType.LPWStr)] string word, out IEnumString value);
    [PreserveSig] int Add([MarshalAs(UnmanagedType.LPWStr)] string word);
    [PreserveSig] int Ignore([MarshalAs(UnmanagedType.LPWStr)] string word);
}

[ComImport, Guid("803E3BD4-2828-4410-8290-418D1D73C762"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IEnumSpellingError
{
    [PreserveSig] int Next(out ISpellingError? value);
}

[ComImport, Guid("B7C82D61-FBE8-4B47-9B27-6C0D2E0DE0A3"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface ISpellingError
{
    [PreserveSig] int get_StartIndex(out uint value);
    [PreserveSig] int get_Length(out uint value);
    [PreserveSig] int get_CorrectiveAction(out int value);
    [PreserveSig] int get_Replacement(out IntPtr value);
}

/// <summary>left22: the one spell checker of the process (PARITY 125), made lazily on the UI thread. Any COM failure turns it off for good: nothing is marked and the menu has
/// no spelling rows. Results are cached per word.</summary>
internal static class SpellChecker
{
    private static readonly Guid ClsidFactory = new("7AB36653-1796-484B-BDFA-E74F1DB7C1DC");
    private static ISpellChecker? _sc;
    private static bool _tried;
    private static readonly Dictionary<string, bool> Cache = new();

    /// <summary>The checker works (made on first use).</summary>
    public static bool Available
    {
        get
        {
            if (!_tried) { _tried = true; Init(); }
            return _sc is not null;
        }
    }

    private static void Init()
    {
        try
        {
            var type = Type.GetTypeFromCLSID(ClsidFactory);
            if (type is null || Activator.CreateInstance(type) is not ISpellCheckerFactory f) return;
            string? ui = null;
            try { ui = global::Windows.Globalization.ApplicationLanguages.Languages.FirstOrDefault(); } catch { }
            if (string.IsNullOrWhiteSpace(ui)) ui = CultureInfo.CurrentUICulture.Name;
            foreach (var tag in SpellRules.Languages(ui))
            {
                try
                {
                    if (f.IsSupported(tag, out var ok) != 0 || ok == 0) continue;
                    if (f.CreateSpellChecker(tag, out var sc) == 0 && sc is not null) { _sc = sc; return; }
                }
                catch (Exception) { }
            }
        }
        catch (Exception e) { BoxTextView.Log("spell init", e); }
    }

    /// <summary>Whether the checker flags the word. False when it is off or on any failure.</summary>
    public static bool IsMisspelled(string word)
    {
        if (!Available) return false;
        var w = SpellRules.Normalise(word);
        if (Cache.TryGetValue(w, out var hit)) return hit;
        var bad = false;
        try
        {
            if (_sc!.Check(w, out var errors) == 0 && errors is not null)
            {
                bad = errors.Next(out var err) == 0 && err is not null;
                if (err is not null) Marshal.ReleaseComObject(err);
                Marshal.ReleaseComObject(errors);
            }
        }
        catch (Exception e) { BoxTextView.Log("spell check", e); return false; }
        if (Cache.Count >= SpellRules.MaxCache) Cache.Clear();
        Cache[w] = bad;
        return bad;
    }

    /// <summary>The checker's suggestions for a word, best first (empty when off).</summary>
    public static List<string> Suggest(string word)
    {
        var res = new List<string>();
        if (!Available) return res;
        try
        {
            if (_sc!.Suggest(SpellRules.Normalise(word), out var en) != 0 || en is null) return res;
            var one = new string[1];
            while (res.Count < 12 && en.Next(1, one, IntPtr.Zero) == 0 && one[0] is { Length: > 0 } s) res.Add(s);
            Marshal.ReleaseComObject(en);
        }
        catch (Exception e) { BoxTextView.Log("spell suggest", e); }
        return res;
    }

    /// <summary>Stop flagging the word for the rest of this run.</summary>
    public static void Ignore(string word) => Change(c => c.Ignore(SpellRules.Normalise(word)));

    /// <summary>Add the word to the user's dictionary.</summary>
    public static void Add(string word) => Change(c => c.Add(SpellRules.Normalise(word)));

    private static void Change(Func<ISpellChecker, int> act)
    {
        if (!Available) return;
        try { act(_sc!); } catch (Exception e) { BoxTextView.Log("spell change", e); }
        Cache.Clear();
        Version++;
    }

    /// <summary>Goes up when Ignore or Add to dictionary changes what is marked (the boxes keep their marks until it does).</summary>
    public static int Version { get; private set; }
}
