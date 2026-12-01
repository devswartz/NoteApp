# Custom repeat stepping in the core

The web's `stepAfter` and `previewOccurrences` (shared/recurrence.ts) now live in `nv-core`
(`crates/nv-core/src/repeat_api.rs`, calendar maths in `recurrence.rs`) and are exported through
uniffi as two free functions. Windows (`Left12Rules.StepAfter` / `Preview`) and Apple should call
these instead of keeping their own copy. Additive only: no existing export changed.

## Signatures

```rust
step_after(rule: TaskRecurrence, date: String) -> Option<String>
preview_occurrences(rule: TaskRecurrence, start: String, limit: u32) -> Vec<String>
```

- `step_after`: the first occurrence strictly after `date`, keeping its interval phase.
  `null`/`nil` when `date` is not a strict real `YYYY-MM-DD`. Ignores `until`/`count`
  (like the web).
- `preview_occurrences`: up to `limit` dates from `start` (included even if the rule would not
  land on it), stopping at `until` (inclusive) or `count` (the first occurrence counts), and after
  1000 steps. Empty list for a bad `start` or `limit` 0. The web's default limit is 5; pass it.

## Rule shape

Not JSON: the existing `TaskRecurrence` uniffi record (the same one tasks, quick add and
`TaskDetail` already use): `freq` ("day" | "week" | "month" | "year" | "weekday"), `interval`
(u32?, 1..365, absent for weekday), `byWeekday` (u32 list, 0 Sunday..6 Saturday, week only),
`byMonthDay` (i32?, 1..31 or -1 last), `byNthWeekday` (`TaskNthWeekday { n: 1..5 or -1,
weekday: 0..6 }`, month only), `until` (YYYY-MM-DD?), `count` (u32?), `basis` (ignored here).
Optional fields default to none, so constructors can leave them out.

## Calls

Swift:
```swift
let rule = TaskRecurrence(freq: "week", interval: 2, byWeekday: [1, 4])
let next = stepAfter(rule: rule, date: "2026-12-03")           // "2026-12-14"
let dates = previewOccurrences(rule: rule, start: "2026-11-30", limit: 4)
// ["2026-11-30", "2026-12-03", "2026-12-14", "2026-12-17"]
```

C# (namespace of the generated bindings, as `N.` in Left12Rules):
```csharp
var rule = new N.TaskRecurrence("week", 2, new uint[] { 1, 4 });
string? next = N.NotiveloCoreMethods.StepAfter(rule, "2026-12-03");   // "2026-12-14"
List<string> dates = N.NotiveloCoreMethods.PreviewOccurrences(rule, "2026-11-30", 4);
```
(uniffi-bindgen-cs puts free functions on the generated static class; use whatever the existing
`CoreVersion` / `PageFormatVersion` calls use. Convert with `DateOnly.ParseExact(s, "yyyy-MM-dd")`.)

## Tests

`cargo test -p nv-core --lib repeat_api` holds the web's cases plus every case from
`Left12RulesTests.Preview_*` (day/3, weekday over a weekend, 2 weeks on Mon+Thu, last day of
month, 15th, 2nd Tuesday, Feb 29 yearly, count, until), so the C# and Rust copies agree.
