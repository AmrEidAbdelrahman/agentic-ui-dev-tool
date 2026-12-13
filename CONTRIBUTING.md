# Contributing

Thanks for your interest in improving Agentic UI Dev Tool. Bug reports, ideas and pull requests are welcome.

## Setup

You need Node.js 20 or later. The repo is a pnpm workspace, and Corepack provides the pinned pnpm version:

```sh
corepack enable
pnpm install
pnpm build
```

## Checks

Run these before opening a pull request. CI runs the first two.

```sh
pnpm typecheck
pnpm test                                  # Vitest unit tests for every package
pnpm --filter <package> e2e -g "<test>"    # Playwright tests that cover your change
```

The end-to-end suites (especially the extension's) are large and start dev servers, so run the tests for the area you changed with `-g` rather than the whole suite. Install the browsers once with `pnpm exec playwright install chromium`.

## Fixtures

`fixtures/` holds small apps that the end-to-end tests run against. Each one starts on a fixed port:

| Fixture | Port |
| --- | --- |
| `vite-react18` | 5118 |
| `vite-react19` | 5119 |
| `next-app` | 5120 |
| `demo-app` | 5130 |
| `vite-vue` | 5141 |
| `vite-svelte` | 5142 |
| `vite-angular` | 5143 |
| `angular-cli` | 5144 |

The React fixtures share components from `fixtures/shared`. After you change them, run `fixtures/sync-shared.sh`.

## Conventions

- TypeScript and ES modules throughout.
- Keep each adapter and handler independent: they depend on `@agentic-ui/core`, not on each other.
- For a user-visible change to the extension, bump the patch `version` in `packages/extension/package.json` and update `packages/extension/README.md` if behaviour changes.
- Document a new connector in `docs/connectors/`.

## Pull requests

- Keep pull requests focused. Describe what changed, why, and how you tested it.
- Add or update tests for behaviour changes.
- By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).

## Reporting security issues

Please don't open a public issue. See [SECURITY.md](SECURITY.md).
