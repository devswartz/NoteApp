# iPhone/iPad simulator tests on GitHub's hosted Macs

One job on `main` runs on GitHub's **standard** hosted `macos-26` runner (Apple silicon) instead of our own Mac:

| Job | Workflow | What it runs | Measured (hosted) |
|---|---|---|---|
| `sim-tests` | `apple-checks.yml` | the XCUITests incl. the scroll test, iPhone and iPad simulator | about 40 min |

Why: the scroll tests take up to two hours per device on the Intel test Mac. Standard hosted runners cost nothing while
the repository is public.

Everything else stays on our own Macs (`docs/ci/self-hosted-main.md`): signing, notarising, uploads and store submits,
the Mac screenshots, the look side-by-sides and iPad typing shots (job `checks` of `apple-checks.yml`), the core build,
and on `main` the whole Apple BDD job.

`rewrite/native` has the same switch and also runs the iPad BDD (`bdd.yml`, job `apple (ipad)`) hosted. On `main` the
Apple BDD is still ONE job for Mac and iPad (`bdd.yml`, job `apple`), and it is given a secret (the suite packages
token), so it stays on our own Mac until that job is split as on `rewrite/native`.

## The switch: repository variable `NV_IOS_SIM_RUNNER`

| Value | The job runs on |
|---|---|
| not set (the default) | hosted `macos-26` while the repository is **public**; our own Mac UI runner as soon as it is **private** |
| `hosted` | hosted `macos-26`, also in a private repository (then every minute is billed: see below) |
| `self` | our own Mac UI runner `[self-hosted, macOS, notivelo-mac, xcode-26]` |

`gh variable set NV_IOS_SIM_RUNNER --body self` moves the job back at once; `gh variable delete NV_IOS_SIM_RUNNER` returns
to the default. No workflow change is needed. Any other value counts as not set. Only these two label sets can come out of
the expression: a "large" or "xlarge" macOS runner (billed even in a public repository) can never be chosen through it.
The variable is one for the repository, so it switches the jobs on `main` and on `rewrite/native` together.

## Rules the hosted job keeps

- **Xcode is pinned.** The hosted image has several Xcodes; the job uses exactly `NV_XCODE_VERSION` (the workflow's env, the
  same version as our Mac) and fails when the image no longer has it. Moving to another Xcode is a change in the workflow.
- **No secrets.** The job is given no secret. The token is read-only (`contents: read`), used to download the prebuilt
  core. Nothing is signed (`CODE_SIGNING_ALLOWED=NO`), uploaded to Apple or published.
- **Logs only.** The hosted job uploads its logs. The pictures the UI tests take are not uploaded from a hosted runner
  (from our own Mac they are, as before).
- **Same triggers as before.** `apple-checks.yml` is only called (`workflow_call`) by `apple-release.yml`: on a store
  release or by hand with `run_ui_tests`. No caller has a `pull_request` trigger, and the job checks the repository and
  the event, so a pull request from a fork starts nothing here.
- **Still a release gate.** `apple-release.yml`'s `build` needs the whole of `apple-checks.yml`, so a failed `sim-tests`
  job stops the archive, upload and submit exactly as a failed scroll step did before.
- **Example data only**: corpus mode, no network account.

## If the repository goes private

Hosted macOS minutes are then billed at a multiple of Linux minutes, and one pass of the job is about 40 macOS minutes.
With the variable not set, the job moves to our own Mac by itself on the day of the flip.
