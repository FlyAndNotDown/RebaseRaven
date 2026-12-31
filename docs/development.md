# Development

## Requirements

- Node.js 22.22.2+ (22.x), 24.15.0+ (24.x), or 26+, with npm.
- Stable Rust, with `rustfmt` and `clippy`.
- Git; the Perforce CLI (`p4`) is needed only for Perforce workspaces.
- The [Tauri 2 platform prerequisites](https://v2.tauri.app/start/prerequisites/).
  macOS builds target Apple Silicon.

```sh
npm ci
npm run dev
```

To create a local application bundle:

```sh
npm run build
```

Bundles are written to `src-tauri/target/release/bundle/`.

## Checks

```sh
rustup component add rustfmt clippy
cargo build --manifest-path src-tauri/Cargo.toml --locked --bin rebaseraven
npm run check:all
```

The binary build supplies the helper needed by SSH askpass integration tests.

| Command | Purpose |
| --- | --- |
| `npm run check` | Source policy, version consistency, TypeScript, ESLint, and frontend tests |
| `npm run check:rust` | rustfmt, Clippy, and Rust tests with the committed lockfile |
| `npm run check:site` | Website typecheck, production build, and asset validation |
| `npm run vite:build` | Frontend production build |
| `npm run check:all` | Both check suites |

Run both suites for a change across the command boundary. Documentation changes
need content, link, and asset checks. State any check or platform you could not
verify. Native CI checks run on pull requests targeting `master`; a successful
check on one operating system does not establish support on the others.

## Local performance checks

Run the opt-in workloads one at a time on an idle machine with the same Git
executable and Rust profile when comparing revisions.

```sh
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib bench_ -- --ignored --nocapture --test-threads=1
```

The synthetic workloads use temporary data. They time the first 80, 800 and
4,000 revisions of one file across a rename in a 100,000-commit history,
cold and warm searches of a 100,000-entry index, and parsing 10,000 Git status
rows or Perforce opened files. They also measure opening a working tree with
1,001 changes, previewing a large diff and 20 individual files, and scanning
the first 5,000 shelves from synthetic Perforce output. The shelf workload
reports CLI call counts and requested rows including read-ahead. Timings
exclude fixture setup, rendering and server latency. The optional existing-repository
benchmark runs only when
`REBASERAVEN_BENCH_REPO` points to a local Git repository.

Run `npx vitest bench --run --reporter=verbose src/lib/commit-graph.bench.ts` to measure
appending and laying out 40,000 synthetic linear commits using the history
page size. Each sample starts with an empty history and excludes Git I/O and
rendering.

For browser rendering measurements, run `npm run vite` and open
[`/scripts/bench-workspace.html`](../scripts/bench-workspace.html) on the local
Vite server. Keep the tab foregrounded at a fixed window size. Reload for each
run and compare several runs on the same browser. The page mounts the Git
workspace with mocked native responses, switches repository tabs, previews
4,000 lines, changes files rapidly, scrolls 100,000 preloaded commits and
selects from 10,000 pending Perforce files. Results include the wait for the
next animation frame. The browser performance timeline records each phase.
Browsers exposing JS heap statistics also log approximate samples to the
console. These measurements exclude native startup, CLI work and real IPC.
The benchmark entry point is separate from the desktop and website builds.

## Repository layout

| Path | Responsibility |
| --- | --- |
| `src/components/` | Workspace panes, dialogs, and shared UI primitives |
| `src/i18n/` | Application language selection and UI resources |
| `src/components/ui/` | Shared controls |
| `src/components/p4/` | Perforce workspace interface |
| `src/state/` | Repository sessions, async actions, refreshes, and selection |
| `src/lib/` | Typed command clients and reusable UI logic |
| `src/types/` | Frontend command models |
| `src-tauri/src/` | Native operations, persistence, credentials, and platform integration |
| `src-tauri/src/git/`, `src-tauri/src/p4/` | CLI adapters and repository operations |
| `scripts/` | Source checks and repository automation |
| `site/` | Product website source |
| `docs/` | Development guide |

Frontend files use kebab-case, with React entry points `App.tsx` and `main.tsx`.
Rust modules use snake_case. Tests live beside pure frontend helpers or with
the Rust module they cover. Keep generated output and local service
configuration outside version control.

Shared agent guidance lives in `AGENTS.md`. Developers can add personal workflow
or environment instructions to the ignored `AGENTS.local.md`; that file is
optional and must not contain requirements for other contributors.

Repository operations run through the selected command-line executables. Rust
owns filesystem and process access; React uses typed clients. Preserve command
behavior, async ownership, cancellation, and bounded loading.

## Website

The website uses React and Vite with the same dependencies, UI primitives,
and theme tokens as the desktop app. It does not call native commands.

```sh
npm run site:dev
npm run check:site
npm run site:preview
```

`check:site` typechecks, builds, and checks the website assets. Vite writes
`site/dist/`.

The interactive preview uses in-memory sample repositories. Share presentational
components such as the diff renderer and changelist dialogs with the desktop app;
keep native commands and desktop state outside those shared components. Demo
operations must preserve the distinction between working, staged, committed,
and shelved changes.

## Localization

The app and website use i18next and react-i18next with English fallback.
Keep translated text in `src/i18n/locales/` for the application and
`site/src/locales/` for the website. Reuse existing keys and interpolation for
dynamic values; keep code, repository fixtures, and developer comments in English.

The website prerenders English at `/` and Chinese at `/zh-CN/`. The `/en/` alias
redirects immediately to `/`. Language pages work without JavaScript and include
matching canonical, alternate-language, and structured metadata. The URL selects
the language; browser preferences apply only when the visitor chooses the browser
language action.

The build generates the sitemap with `lastmod` timestamps for both canonical
language pages. Publication compares each page with the previous website revision
and preserves its timestamp when the generated page is unchanged.
