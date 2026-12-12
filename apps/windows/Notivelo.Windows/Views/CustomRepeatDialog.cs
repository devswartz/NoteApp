using System.Globalization;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using N = Notivelo.Native;

namespace Notivelo.Windows.Views;

/// <summary>"Custom…" in the repeat menu (the web's CustomRecurrence): every N days / weekdays / weeks / months / years, the days of a week, a day of the month or "the 2nd Tuesday" or the last
/// day, an end date or a count, and whether the next date counts from the due date or from completion. The summary line is the core's words for the rule being built; Save hands the rule back.</summary>
internal static class CustomRepeatDialog
{
    private static readonly int[] WeekOrder = { 1, 2, 3, 4, 5, 6, 0 };
    private static readonly string[] DayShort = { "Su", "Mo", "Tu", "We", "Th", "Fr", "Sa" };

    public static void Show(OverlayHost host, N.TaskRecurrence? current, string anchor, Action<N.TaskRecurrence> save)
    {
        Brush B(string k) => ThemeBrushes.Get(k, host);
        var f = Left11Rules.StartRepeat(current, anchor);
        var body = new StackPanel { Spacing = 12 };
        var summary = Ui.Text("", 14, B("Text"), 650);
        summary.TextWrapping = TextWrapping.Wrap; summary.TextTrimming = TextTrimming.None;
        AutomationProperties.SetAutomationId(summary, "custom-summary");
        var first = Ui.Text("", 12.5, B("TextMuted"));
        first.TextWrapping = TextWrapping.Wrap;
        AutomationProperties.SetAutomationId(first, "custom-preview");
        var save_ = Dialogs.Btn(host, "Save", true, id: "custom-save");
        var back = Dialogs.Btn(host, "Back", false, id: "custom-back");

        void Summary()
        {
            var rule = Left11Rules.BuildRepeat(f, anchor);
            save_.IsEnabled = rule is not null;
            summary.Text = rule is null ? "Pick an end date" : TaskLogic.Describe(rule, anchor);
            AutomationProperties.SetName(summary, summary.Text);
            first.Text = rule is null ? "" : Left12Rules.PreviewText(TaskLogic.ParseDay(TaskLogic.FirstOccurrence(rule, anchor)) is { } d ? Left12Rules.Preview(rule, d) : Array.Empty<DateOnly>());
        }

        StackPanel Seg(IEnumerable<(string Label, string Key)> items, string selected, Action<string> pick, string idPrefix)
        {
            var seg = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 2, Padding = new Thickness(2), Background = B("BgSubtle"), BorderBrush = B("Border"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(8), HorizontalAlignment = HorizontalAlignment.Left };
            foreach (var (label, key) in items)
            {
                var on = key == selected;
                var b = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 28, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(6), Background = on ? B("Bg") : null, Content = Ui.Text(label, 13, on ? B("Text") : B("TextMuted"), 500) };
                AutomationProperties.SetAutomationId(b, idPrefix + key);
                AutomationProperties.SetName(b, label + (on ? " (selected)" : ""));
                var k = key;
                b.Click += (_, _) => { pick(k); Draw(); };
                seg.Children.Add(b);
            }
            return seg;
        }

        TextBox Num(int value, int min, int max, Action<int> set, string id, string name)
        {
            var t = new TextBox { Text = value.ToString(CultureInfo.InvariantCulture), Width = 64, Height = 32, FontSize = 14, Padding = new Thickness(8, 5, 8, 5), CornerRadius = new CornerRadius(8) };
            AutomationProperties.SetAutomationId(t, id);
            AutomationProperties.SetName(t, name);
            t.TextChanged += (_, _) => { if (int.TryParse(t.Text, NumberStyles.None, CultureInfo.InvariantCulture, out var v)) { set(Math.Clamp(v, min, max)); Summary(); } };
            return t;
        }

        StackPanel Row(string label, params UIElement[] items)
        {
            var r = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
            r.Children.Add(Ui.Text(label, 13, B("TextMuted")).With(t => { t.VerticalAlignment = VerticalAlignment.Center; t.MinWidth = 40; }));
            foreach (var i in items) r.Children.Add(i);
            return r;
        }

        UIElement Days(IReadOnlyList<int> picked, Action<int> toggle, string idPrefix)
        {
            var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4 };
            foreach (var d in WeekOrder)
            {
                var on = picked.Contains(d);
                var b = new Button
                {
                    Style = Ui.Style("GhostButtonStyle"), Width = 34, Height = 30, Padding = new Thickness(0), CornerRadius = new CornerRadius(15),
                    Background = on ? B("AccentSolid") : B("BgSubtle"), BorderBrush = on ? B("AccentSolid") : B("Border"), BorderThickness = new Thickness(1),
                    Content = Ui.Text(DayShort[d], 12.5, on ? B("TextOnAccent") : B("Text"), 600),
                };
                AutomationProperties.SetAutomationId(b, idPrefix + d);
                AutomationProperties.SetName(b, TaskLogic.WeekShort[d] + (on ? " (selected)" : ""));
                var dd = d;
                b.Click += (_, _) => { toggle(dd); Draw(); };
                row.Children.Add(b);
            }
            return row;
        }

        void Draw()
        {
            body.Children.Clear();
            var units = new[] { ("Day", "day"), ("Weekday", "weekday"), ("Week", "week"), ("Month", "month"), ("Year", "year") };
            if (f.Unit != "weekday") body.Children.Add(Row("Every", Num(f.Every, 1, 365, v => f = f with { Every = v }, "custom-every", "Every")));
            body.Children.Add(Row(f.Unit == "weekday" ? "Every" : "", Seg(units, f.Unit, k => f = f with { Unit = k }, "custom-unit-")));
            if (f.Unit == "week")
                body.Children.Add(Days(f.Days, d => f = f with { Days = f.Days.Contains(d) ? f.Days.Where(x => x != d).ToList() : f.Days.Append(d).ToList() }, "custom-day-"));
            if (f.Unit == "month")
            {
                body.Children.Add(Seg(new[] { ("On day", "day"), ("On the nth weekday", "nth"), ("On the last day", "last") }, f.MonthMode, k => f = f with { MonthMode = k }, "custom-month-"));
                if (f.MonthMode == "day") body.Children.Add(Row("Day", Num(f.MonthDay, 1, 31, v => f = f with { MonthDay = v }, "custom-monthday", "Day of month")));
                if (f.MonthMode == "nth")
                {
                    body.Children.Add(Seg(new[] { 1, 2, 3, 4, -1 }.Select(n => (Left11Rules.NthLabel(n), n.ToString(CultureInfo.InvariantCulture))), f.Nth.ToString(CultureInfo.InvariantCulture),
                        k => f = f with { Nth = int.Parse(k, CultureInfo.InvariantCulture) }, "custom-nth-"));
                    body.Children.Add(Days(new[] { f.NthDay }, d => f = f with { NthDay = d }, "custom-nthday-"));
                }
            }
            body.Children.Add(Row("Ends", Seg(new[] { ("Never", "never"), ("On date", "until"), ("After", "count") }, f.Ends, k => f = f with { Ends = k }, "custom-ends-")));
            if (f.Ends == "until")
            {
                var min = TaskLogic.ParseDay(anchor) ?? DateOnly.FromDateTime(DateTime.Now);
                var pick = new CalendarDatePicker { PlaceholderText = "Pick an end date", FirstDayOfWeek = global::Windows.Globalization.DayOfWeek.Monday, MinDate = new DateTimeOffset(min.Year, min.Month, min.Day, 0, 0, 0, TimeSpan.Zero), Width = 200 };
                if (TaskLogic.ParseDay(f.Until) is { } u) pick.Date = new DateTimeOffset(u.Year, u.Month, u.Day, 12, 0, 0, TimeSpan.Zero);
                AutomationProperties.SetAutomationId(pick, "custom-until");
                AutomationProperties.SetName(pick, "End date");
                pick.DateChanged += (_, e) => { if (e.NewDate is { } d) { f = f with { Until = TaskLogic.Day(new DateOnly(d.Year, d.Month, d.Day)) }; Summary(); } };
                body.Children.Add(Row("", pick));
            }
            if (f.Ends == "count")
                body.Children.Add(Row("", Num(f.Count, 1, 10000, v => f = f with { Count = v }, "custom-count", "Occurrences"), Ui.Text("times", 13, B("TextMuted")).With(t => t.VerticalAlignment = VerticalAlignment.Center)));
            body.Children.Add(Row("From", Seg(new[] { ("Due date", "due"), ("Completion", "completion") }, f.FromCompletion ? "completion" : "due", k => f = f with { FromCompletion = k == "completion" }, "custom-basis-")));
            Summary();
        }

        var panel = new StackPanel { Spacing = 12 };
        panel.Children.Add(Ui.Text("Custom repeat", 16, B("Text"), 650));
        panel.Children.Add(body);
        panel.Children.Add(Ui.HLine(B("Border")));
        var sum = new StackPanel { Spacing = 2 };
        sum.Children.Add(summary); sum.Children.Add(first);
        panel.Children.Add(sum);
        var buttons = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 4, 0, 0) };
        buttons.Children.Add(back); buttons.Children.Add(save_);
        panel.Children.Add(buttons);
        Draw();

        var layer = host.Show(Dialogs.Card(host, 440, panel), HorizontalAlignment.Center, VerticalAlignment.Top, new Thickness(0, 100, 0, 0));
        back.Click += (_, _) => layer.Close();
        save_.Click += (_, _) =>
        {
            if (Left11Rules.BuildRepeat(f, anchor) is not { } rule) return;
            layer.Close();
            save(rule);
        };
    }
}
