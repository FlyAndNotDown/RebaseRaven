# Agent guide

## Before starting

- Read `AGENTS.local.md` at the repository root if it exists. It supplements
  this guide with developer-specific instructions. Never commit the file or
  its contents, and keep the project buildable without it.
- Read [CONTRIBUTING.md](CONTRIBUTING.md) and the
  [development guide](docs/development.md) before making changes.

## Contribution workflow

- Base contributions on `dev`. Preserve uncommitted work and avoid destructive
  Git operations.
- Keep each change focused. Only change dependency versions, generated assets,
  or existing behavior when the task requires it.
- Write commit messages in English using Conventional Commits.

## Choosing dependencies

- Before adding a direct dependency, check whether the standard library or
  an existing dependency already covers the use case. Prefer maintained
  projects with a compatible license and support for the target platforms.
- For a project with fewer than 100 stars or no verifiable star count, check
  its upstream history, recent maintenance, package downloads, and adoption
  by other projects. Account for split repositories and shared workspaces.
  Use stars as a review signal, never as the sole reason to accept or reject a
  dependency.
- Avoid deprecated or abandoned packages when a maintained option exists.
  Briefly explain the tradeoffs and alternatives in the change summary when
  choosing a little-known or unmaintained dependency.
- Review lockfile changes for new transitive dependencies, install scripts,
  and native code. Give extra scrutiny to packages that handle credentials,
  run commands, or participate in builds and updates.

## Security and privacy

- Never commit or upload secrets such as API keys, private keys, or credentials.
- Never commit or upload private machine details. These include personal
  paths, local environment names, usernames, hostnames, IP addresses, and
  machine configuration.
- Apply both rules to code, fixtures, documentation, logs, screenshots, and
  commit messages. Use fictional, portable test data and placeholders.
- Keep temporary files and generated artifacts untracked. The project must work
  without a developer's private setup or service accounts.

## Architecture and code quality

- Favor maintainable code over shortcuts. Refactor within the scope of the
  change to remove duplication and clarify responsibilities.
- Use React and TypeScript for the interface. Keep filesystem access, process
  management, and native integration in Rust. Keep frontend command types in
  sync with their Rust counterparts.
- Preserve the behavior of the installed Git and Perforce command-line tools.
- Preserve cancellation support and make it clear which component owns each
  asynchronous task. Limit the amount of data loaded at once to keep large
  repositories responsive.
- Use kebab-case for frontend files and snake_case for Rust modules. Keep the
  existing entry point names `App.tsx` and `main.tsx`.

## UI design

- Before designing a UI, review well-designed repositories and relevant,
  highly starred design skills. Use these references to guide layout and
  interaction decisions.
- Organize the interface around user tasks. Make primary actions easy to find
  and provide clear, accessible feedback.
- Reuse shared shadcn/ui controls, theme tokens, and interaction patterns.
  Prefer short labels, icons, and tooltips. Keep interactions accessible.
- Omit secondary labels and descriptions when the layout already conveys
  the same information.
- Inspect the rendered UI in the running app or browser. Check layout, spacing,
  contrast, and key interaction states. Code review and automated checks alone
  are insufficient.

## Language and localization

- Write code, comments, fixtures, and shared development documentation in
  English. Keep translations in locale resources or localized documentation.
- Use `src/i18n/locales/` for app translations and `site/src/locales/` for
  website translations. Use English as the fallback for both.

## Validation

- Run the [checks](docs/development.md#checks) for the affected code. Run both
  frontend and Rust checks when changing the command boundary between them.
- Keep tests beside the code they cover. Test observable behavior and add
  regression coverage when behavior changes.
- Build the `rebaseraven` binary before running Rust tests that use SSH askpass.
- For documentation changes, verify the content, links, and referenced assets.
  Check generated assets whenever they change.
- Report what you checked and which platforms or behaviors remain unverified.
