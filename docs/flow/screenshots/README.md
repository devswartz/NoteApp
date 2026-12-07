Screenshots of Notivelo Flow from the `e2e-flow` job (tests/e2e/62-flow.spec.ts, demo graph from scripts/flow-seed.ts, positions only: no groups), light and dark:
`00` graph list; `01` the overview (every real relationship drawn, floating, labels on hover); `02` a card dragged elsewhere; `03` focus on a node;
`05` a relationship selected with "Show all connections"; `06` filters; `07`/`08` dark theme; `09` snap to grid on (24 px);
`10` floating edges (a card dropped straight below another, the edge runs straight down); `11` card sizes (long titles wrap, a selected card shows resize handles);
`12` collision-aware label placement; `13` a circle arrangement made with the circle pattern (`flow_arrange`);
`14` edge sides (a stacked column linking to a card on its right leaves by the right sides, ends spread along Rust core's left side; a card directly below is reached bottom to top by two relationships; a card on the left by the left side);
`15` port order (two stacked sources entering one side of a target: the upper source enters higher, the same curve style for both, no crossing).
`16` auto layout (the web "Auto layout" button on the seeded graph: the server's elkjs layout, the same engine and options as `flow_arrange` `auto`).
`17` compact auto layout (v1.5.24: the default density, the gap between layers sized by the labels; compare `16`).
`18` the History panel after Ctrl+Z took the auto layout back (every change, who made it, restore any version).
