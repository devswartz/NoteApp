# iPhone/iPad simulator tests on GitHub's hosted Macs

Two jobs run on GitHub's **standard** hosted `macos-26` runner (Apple silicon) instead of our own Mac:

| Job | Workflow | What it runs | Measured (hosted) |
|---|---|---|---|
| `apple (ipad)` | `bdd.yml` | the shared BDD scenarios on an iPad simulator | 18–24 min |
| `sim-tests` | `apple-checks.yml` | the XCUITests incl. the scroll test, iPhone and iPad simulator | about 40 min |

Why: the Intel test Mac cannot start an app in the iPad simulator, so the iPad BDD never produced a result there, and the
scroll tests take up to two hours per device on it. Standard hosted runners cost nothing while the repository is public.

Everything else stays on our own Macs (`docs/ci/self-hosted-rewrite.md`): signing, notarising, uploads and store submits,
the Mac BDD, the Mac screenshots, the look side-by-sides and iPad typing shots, the core build.

## The switch: repository variable `NV_IOS_SIM_RUNNER`

| Value | The two jobs run on |
|---|---|
| not set (the default) | hosted `macos-26` while the repository is **public**; our own Mac UI runner as soon as it is **private** |
| `hosted` | hosted `macos-26`, also in a private repository (then every minute is billed: see below) |
| `self` | our own Mac UI runner `[self-hosted, macOS, notivelo-mac, xcode-26]` |

`gh variable set NV_IOS_SIM_RUNNER --body self` moves both jobs back at once; `gh variable delete NV_IOS_SIM_RUNNER` returns
to the default. No workflow change is needed. Any other value counts as not set. Only these two label sets can come out of
the expression: a "large" or "xlarge" macOS runner (billed even in a public repository) can never be chosen through it.

## Rules the hosted jobs keep

- **Xcode is pinned.** The hosted image has several Xcodes; the job uses exactly `NV_XCODE_VERSION` (the workflow's env, the
  same version as our Mac) and fails when the image no longer has it. Moving to another Xcode is a change in the workflow.
- **No secrets.** Neither job is given a secret. The token is read-only (`contents: read`), used to download the prebuilt
  core. Nothing is signed (`CODE_SIGNING_ALLOWED=NO`), uploaded to Apple or published.
- **Logs and JUnit only.** The hosted jobs upload their logs and, for BDD, the JUnit file. The result bundle and the
  pictures the UI tests take are not uploaded from a hosted runner (from our own Mac they are, as before).
- **Same triggers as before.** Neither workflow has a `pull_request` trigger, and both jobs check the repository and the
  event, so a pull request from a fork starts nothing here. The iPad BDD still starts through `apple-bdd.yml`'s gate (one
  suite per window), by hand, or from a release; the UI tests by hand or from a store release.
- **Side by side.** The iPad BDD job does not wait for the Mac BDD job (no `needs`): hosted, it does not use that Mac.
  With `self` (or a private repository) both want the one Mac UI runner, which takes one job at a time: they never
  overlap, but which goes first is then up to GitHub's queue. Before a second runner gets those labels, put `needs:
  apple-mac` back on the iPad job.
- **Example data only**: BDD mode and corpus mode, no network account.

## If the repository goes private

Hosted macOS minutes are then billed at a multiple of Linux minutes, and one pass of both jobs is about 60 macOS minutes.
With the variable not set, both jobs move to our own Mac by themselves on the day of the flip. Mind that the Intel Mac
cannot run the iPad BDD (it reports a setup failure, never a pass): before a private flip, an Apple-silicon Mac of our own
or Xcode Cloud's free hours has to take these two jobs.
