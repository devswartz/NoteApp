//! Custom-repeat stepping for the apps: the web's `stepAfter` and `previewOccurrences`
//! (shared/recurrence.ts), exported once so Windows and Apple don't each keep a copy.
//! Dates are strict `YYYY-MM-DD` strings; a date that isn't one gives `None` / an empty list.

use nv_api::Recurrence;

use crate::recurrence::{fmt, parse, step_after as step_days};
use crate::task_detail::TaskRecurrence;

/// The first occurrence strictly after `date`, keeping its interval phase. None when `date` is
/// not a real `YYYY-MM-DD`.
#[uniffi::export]
pub fn step_after(rule: TaskRecurrence, date: String) -> Option<String> {
    let z = parse(&date)?;
    Some(fmt(step_days(&Recurrence::from(&rule), z)))
}

/// Up to `limit` occurrences from `start` (included), stopping at the rule's end date or count
/// (and after 1000 steps, as the web does). Empty when `start` is not a real `YYYY-MM-DD`.
#[uniffi::export]
pub fn preview_occurrences(rule: TaskRecurrence, start: String, limit: u32) -> Vec<String> {
    let rule = Recurrence::from(&rule);
    let mut out: Vec<String> = Vec::new();
    let Some(mut d) = parse(&start) else {
        return out;
    };
    let limit = limit as usize;
    for _ in 0..1000 {
        if out.len() >= limit {
            break;
        }
        let s = fmt(d);
        // The web compares the strings, which for real dates is the date order.
        if rule.until.as_deref().is_some_and(|u| s.as_str() > u) {
            break;
        }
        if rule.count.is_some_and(|c| c > 0 && out.len() >= c as usize) {
            break;
        }
        out.push(s);
        d = step_days(&rule, d);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_detail::TaskNthWeekday;

    fn rule(freq: &str, interval: Option<u32>) -> TaskRecurrence {
        TaskRecurrence {
            freq: freq.into(),
            interval,
            by_weekday: None,
            by_month_day: None,
            by_nth_weekday: None,
            until: None,
            count: None,
            basis: None,
        }
    }
    fn prev(r: &TaskRecurrence, start: &str, limit: u32) -> Vec<String> {
        preview_occurrences(r.clone(), start.into(), limit)
    }
    fn step(r: &TaskRecurrence, d: &str) -> String {
        step_after(r.clone(), d.into()).unwrap()
    }

    #[test]
    fn steps_by_day_and_weekday() {
        assert_eq!(step(&rule("day", Some(3)), "2026-12-01"), "2026-12-04");
        assert_eq!(step(&rule("day", Some(1)), "2026-12-31"), "2027-01-01");
        // 2026-12-04 is a Friday
        assert_eq!(step(&rule("weekday", None), "2026-12-04"), "2026-12-07");
        assert_eq!(step(&rule("weekday", None), "2026-12-05"), "2026-12-07");
    }

    #[test]
    fn preview_steps_along_the_rule() {
        assert_eq!(
            prev(&rule("day", Some(3)), "2026-12-01", 4),
            ["2026-12-01", "2026-12-04", "2026-12-07", "2026-12-10"]
        );
        assert_eq!(
            prev(&rule("weekday", None), "2026-12-04", 4),
            ["2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09"]
        );
        let mut w = rule("week", Some(2));
        w.by_weekday = Some(vec![1, 4]);
        assert_eq!(
            prev(&w, "2026-11-30", 4),
            ["2026-11-30", "2026-12-03", "2026-12-14", "2026-12-17"]
        );
        // a week rule with days, phase kept from a Thursday: next is the following Monday + interval
        assert_eq!(step(&w, "2026-12-03"), "2026-12-14");
        // weekdays in any order, duplicates ignored
        w.by_weekday = Some(vec![4, 1, 4]);
        assert_eq!(step(&w, "2026-11-30"), "2026-12-03");
        // no days: every n weeks
        assert_eq!(step(&rule("week", Some(2)), "2026-12-01"), "2026-12-15");
    }

    #[test]
    fn preview_months_years_and_the_end_of_the_series() {
        let mut m = rule("month", Some(1));
        m.by_month_day = Some(-1);
        assert_eq!(
            prev(&m, "2026-01-31", 3),
            ["2026-01-31", "2026-02-28", "2026-03-31"]
        );
        m.by_month_day = Some(15);
        assert_eq!(prev(&m, "2026-12-15", 2), ["2026-12-15", "2027-01-15"]);
        // no day: keeps the day of the month, clamped
        assert_eq!(step(&rule("month", Some(1)), "2026-01-31"), "2026-02-28");
        assert_eq!(step(&rule("month", Some(2)), "2026-01-15"), "2026-03-15");
        // the 2nd Tuesday
        let mut n = rule("month", Some(1));
        n.by_nth_weekday = Some(TaskNthWeekday { n: 2, weekday: 2 });
        assert_eq!(prev(&n, "2026-12-08", 2), ["2026-12-08", "2027-01-12"]);
        // the last Friday; the 5th Monday skips months without one
        n.by_nth_weekday = Some(TaskNthWeekday { n: -1, weekday: 5 });
        assert_eq!(step(&n, "2026-12-01"), "2026-12-25");
        n.by_nth_weekday = Some(TaskNthWeekday { n: 5, weekday: 1 });
        assert_eq!(step(&n, "2026-11-30"), "2027-03-29");
        // years, Feb 29
        let mut y = rule("year", Some(1));
        y.by_month_day = Some(29);
        assert_eq!(prev(&y, "2028-02-29", 2), ["2028-02-29", "2029-02-28"]);
        // end date and count
        let mut c = rule("day", Some(1));
        c.count = Some(2);
        assert_eq!(prev(&c, "2026-12-01", 5).len(), 2);
        let mut u = rule("day", Some(1));
        u.until = Some("2026-12-02".into());
        assert_eq!(prev(&u, "2026-12-01", 5), ["2026-12-01", "2026-12-02"]);
        // start after the end date: nothing
        assert!(prev(&u, "2026-12-03", 5).is_empty());
        assert!(prev(&u, "2026-12-01", 0).is_empty());
    }

    #[test]
    fn dates_must_be_strict() {
        let r = rule("day", Some(1));
        for bad in ["2026-2-1", "2026-02-30", "26-01-01", "", "2026-12-01T00:00"] {
            assert_eq!(step_after(r.clone(), bad.into()), None, "{bad}");
            assert!(prev(&r, bad, 3).is_empty(), "{bad}");
        }
    }
}
