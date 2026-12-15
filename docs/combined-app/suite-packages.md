# Suite packages: how Notivelo installs `@suite/contracts` and the module packages

Combined-app plan, Phase 1 (step N3b). The suite's packages are private, but this repo is public, so the packages are
not on a registry and their tarballs are never committed. Each one is an `npm pack` tarball attached to a GitHub release
of a private repo:

| Package | Repo | Tag | Asset |
|---|---|---|---|
| `@suite/contracts` 0.1.0 | devswartz/suite | `contracts-v0.1.0` | `suite-contracts-0.1.0.tgz` |
| `@suite-app/files-web` 0.1.0 | devswartz/files | `files-web-v0.1.0` | `suite-app-files-web-0.1.0.tgz` |

## How it works

- `package.json` depends on each package as `file:vendor/suite/<asset>.tgz`. `package-lock.json` records the sha512
  `integrity` of each tarball, so every install gets exactly the locked bytes.
- `vendor/suite/sources.json` maps each asset name to its repo and tag.
- `vendor/suite/*.tgz` is git-ignored.
- `scripts/fetch-suite-packages.mjs` runs before every `npm ci`:
  - For each `file:vendor/suite/*.tgz` dependency that is missing, it downloads the asset through the GitHub API
    (`GET /repos/{repo}/releases/tags/{tag}`, then the asset with `Accept: application/octet-stream`).
  - It then checks every tarball against the lockfile integrity. A mismatch stops the build.
  - It does nothing while `package.json` has no such dependency, which is the state today.
  - `--check` verifies only and never downloads.

## The token

Use a fine-grained personal access token with read-only access:

- resource owner `devswartz`;
- only the repositories `suite` and `files`;
- permission **Contents: Read-only** (release assets need nothing more).

Store it as the repo secret `SUITE_PACKAGES_TOKEN`. It expires: set a reminder to rotate it, because builds stop at
the fetch step once it lapses.

The script looks for the token in this order:

1. the env var `SUITE_PACKAGES_TOKEN`;
2. the file named by `SUITE_PACKAGES_TOKEN_FILE`;
3. the BuildKit secret file `/run/secrets/suite_packages_token`.

It never prints the token. When every tarball is already present it needs no token.

## CI

- Every job that runs `npm ci` first runs a "Suite packages" step with `SUITE_PACKAGES_TOKEN` from secrets.
  - Workflows: ci, e2e, bdd (web and apple), desktop, mobile, mac-app-store, flow-ci and publish.
  - The step is guarded by `[ -f scripts/fetch-suite-packages.mjs ]`, so a `web_ref` or `native_ref` that predates
    the script still builds.
- The reusable workflows (e2e, bdd, publish) declare the secret under `workflow_call`. Their callers (ci, release,
  apple-release) pass it explicitly; `secrets: inherit` isn't used.
- Docker (the `docker` job in ci.yml and publish.yml): the runner fetches the tarballs into the build context, and
  the Dockerfile only verifies them. The image build gets no token at all.
- Limits, once the dependency is added:
  - pull requests from forks and Dependabot PRs don't get repo secrets, so their builds fail at the fetch step;
  - Dependabot has its own secret store if that matters.

## Docker builds outside CI

The base stage of the Dockerfile copies `vendor/suite/` and the script and runs it with a BuildKit secret mount:

```
RUN --mount=type=secret,id=suite_packages_token,required=false node scripts/fetch-suite-packages.mjs
```

The secret exists only for that one step and is never written to a layer or the build cache. Only the tarballs are,
and the image contains their code anyway. So either:

- fetch first and build as usual (`node scripts/fetch-suite-packages.mjs`, then `docker build .`), or
- let the build fetch: `SUITE_PACKAGES_TOKEN=… docker build --secret id=suite_packages_token,env=SUITE_PACKAGES_TOKEN .`

Never pass the token as a `--build-arg`, because build args end up in the image history.

## Local development

```
SUITE_PACKAGES_TOKEN="$(gh auth token)" node scripts/fetch-suite-packages.mjs && npm ci
```

Any token that can read the two repos works, including your own `gh` login.

## Adding or bumping a package

1. Add the asset to `vendor/suite/sources.json` (repo and tag).
2. Set the dependency in `package.json`, e.g. `"@suite/contracts": "file:vendor/suite/suite-contracts-0.1.0.tgz"`.
3. Run `node scripts/fetch-suite-packages.mjs`. It downloads the tarball and warns that it isn't locked yet.
4. Run `npm install`, then commit `package.json`, `package-lock.json` and `sources.json`. Never commit the tarball. CI
   refuses a dependency that isn't locked.

## The swap to the real packages (pending the releases)

Until the releases exist, the host builds against the 0.1.0 types only:

- `tsconfig.json` maps `@suite/contracts` to `vendor/suite/contracts-0.1.0.d.ts`, a verbatim copy of the 0.1.0
  declarations from suite 3dd4771.
- The host imports the contract with `import type` only, so nothing resolves it at run time. A test in
  `tests/x-prefix.test.ts` enforces this.

When the tarballs are published:

1. **`@suite/contracts`**:
   - add the dependency (steps above, as a regular dependency, since its helpers are run-time code);
   - delete `vendor/suite/contracts-0.1.0.d.ts` and the `paths` entry in `tsconfig.json`.
   - The package ships TypeScript source (`exports: ./src/index.ts`). Vite and `tsc` with `moduleResolution: bundler`
     handle that. Its `@types/react` peer is already 19.3.3 here (N4).
2. **`@suite-app/files-web`**:
   - add the dependency;
   - in `src/modules/registry.ts`, set `Routes: lazy(() => import('@suite-app/files-web'))` and delete
     `src/modules/stub/`.
   - Peer deps: react, react-dom and yjs are all here. `vite.config.ts` dedupes them, so the module shares Notivelo's
     copies.
   - Keep `id`, `title`, `icon` and `apiBase` as literals that match the package's `manifest`. A static
     `import { manifest } from '@suite-app/files-web'` would pull the whole module into the shell's main chunk.
     Alternatively, the package could add a tiny `./manifest` export.
3. The Tauri and Capacitor builds bundle the lazy chunk too, even though the shells hide modules (plan A-N8). That
   is why desktop, mobile and mac-app-store also fetch the packages.

## What the host passes a module (`ModuleProps`, `@suite/contracts` 0.1.0)

| Prop | Notivelo passes |
|---|---|
| `workspaceId` | The workspace's core org id. Workspaces without one show "not available in this workspace yet" and mount nothing |
| `user` | `{ id, name, email }` of the signed-in user. `id` is Notivelo's user id; the core `sub` is in the verify answer (open question below) |
| `navigate(to)` | The host router's navigate, for absolute in-app paths |
| `notify(message, tone?)` | The host toast; `error` and `info` map onto it directly |
| `apiBase` | `SuiteModule.apiBase` (`/x/files`) |
| `basePath` | `/w/<wsId>/<id>` |
| `path` | The path below `basePath` (`/`, `/doc/1`) |
| `onSessionExpired()` | One `GET /api/me` (deduplicated). Our API client refreshes the session or runs the host's sign-out. A live session also gets a fresh CSRF cookie |

Open question for the Suite side: the contract says `SessionUser.id` is the core subject in the combined app. The
web client doesn't know the core `sub` today; only the server does (and the session-verify answer gives it to BFFs).
For now `user.id` is Notivelo's id, so modules should key users on what their BFF gets from verify (`sub`), not on
`user.id`. We can add the core sub to `/api/me` if modules need it in the browser.
