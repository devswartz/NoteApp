using N = Notivelo.Native;

namespace Notivelo.Windows.Text;

/// <summary>What a key in a task line's title field (BoxTextView.TitleEdit.cs) did to the line.</summary>
public enum TitleKeyOutcome
{
    /// <summary>The line is where it was.</summary>
    Nothing,
    /// <summary>The task line moved a level in or out; it is still a task and its title keeps the keyboard.</summary>
    Moved,
    /// <summary>The (empty) task became an ordinary empty line in its place; the caret is in that line.</summary>
    PlainLine,
}

/// <summary>A line of the box as <see cref="TitleKeyRules.ArrowCaret"/> reads it: where it starts in the view's text and how long it is, whether
/// it holds text (not a task's title line, a rule or a picture) and whether it is hidden.</summary>
public readonly record struct TitleLine(int Offset, int Len, bool IsText, bool Hidden);

/// <summary>Tab, Shift+Tab, Backspace at the start and Enter in an empty title, in a task line's title field, on the box's editing session: the
/// engine's keys on a task title, as the web's TaskRef.tsx onKeyDown and the Mac's title field do them.</summary>
public static class TitleKeyRules
{
    /// <summary>The session's keyboard goes to the task's title, which it is told (<paramref name="title"/> is what the field holds: the session
    /// doesn't hear of typing in the field). False when the task is not in this box.</summary>
    private static bool Focus(N.EditorSession session, string taskId, string title)
    {
        if (!session.BoxTaskIds().Contains(taskId)) return false;
        session.Command("focusTitle", System.Text.Json.JsonSerializer.Serialize(new { id = taskId }));
        session.ReplaceRange(0, uint.MaxValue, title);
        return true;
    }

    /// <summary>Tab (one level in, under the line above) or Shift+Tab (<paramref name="outdent"/>: one level out). The title keeps the keyboard
    /// whether or not the line could move. False when the task is not in this box.</summary>
    public static bool Nest(N.EditorSession session, string taskId, string title, bool outdent)
    {
        if (!Focus(session, taskId, title)) return false;
        session.Key(outdent ? "Shift+Tab" : "Tab");
        return true;
    }

    /// <summary>Backspace with the caret at the start of the title: a nested task goes one level out (never deleted); at the top level an empty
    /// task becomes a plain line and a named one stays as it is.</summary>
    public static TitleKeyOutcome BackspaceAtStart(N.EditorSession session, string taskId, string title)
    {
        if (!Focus(session, taskId, title)) return TitleKeyOutcome.Nothing;
        if (!session.Command("titleBackspaceAtStart", "{}")) return TitleKeyOutcome.Nothing;
        return session.BoxTaskIds().Contains(taskId) ? TitleKeyOutcome.Moved : TitleKeyOutcome.PlainLine;
    }

    /// <summary>Whether an arrow key in the title field leaves it, and which way (the web's TaskRef.tsx onKeyDown): Up always goes to the text
    /// above (-1) and Down to the text below (1); Left only with the caret at the very start and nothing selected, Right only with the selection
    /// starting at the end. 0: the key is the field's.</summary>
    public static int ArrowLeaves(string key, int selectionStart, int selectionLength, int textLength) => key switch
    {
        "ArrowUp" => -1,
        "ArrowDown" => 1,
        "ArrowLeft" when selectionStart == 0 && selectionLength == 0 => -1,
        "ArrowRight" when selectionStart == textLength => 1,
        _ => 0,
    };

    /// <summary>Where the caret goes when an arrow leaves the title of the task on line <paramref name="taskLine"/> (the web's shownSelection):
    /// down, the start of the next shown text line (the task's first note line when its notes show, else the text after it); up, the end of the
    /// nearest shown text line above. Task lines without text and hidden lines are passed over. With no text that way, the nearest the other
    /// way (ProseMirror's Selection.near); null when the box has no text line at all.</summary>
    public static int? ArrowCaret(IReadOnlyList<TitleLine> lines, int taskLine, bool down)
    {
        int? Below() { for (var i = taskLine + 1; i < lines.Count; i++) if (lines[i].IsText && !lines[i].Hidden) return lines[i].Offset; return null; }
        int? Above() { for (var i = Math.Min(taskLine, lines.Count) - 1; i >= 0; i--) if (lines[i].IsText && !lines[i].Hidden) return lines[i].Offset + lines[i].Len; return null; }
        return down ? Below() ?? Above() : Above() ?? Below();
    }

    /// <summary>Enter in an empty title: the task leaves task mode (an ordinary empty line in its place, its notes under it).</summary>
    public static TitleKeyOutcome EnterEmpty(N.EditorSession session, string taskId, string title)
    {
        if (title.Trim().Length > 0 || !Focus(session, taskId, title)) return TitleKeyOutcome.Nothing;
        if (!session.Key("Enter")) return TitleKeyOutcome.Nothing;
        return session.BoxTaskIds().Contains(taskId) ? TitleKeyOutcome.Nothing : TitleKeyOutcome.PlainLine;
    }
}
