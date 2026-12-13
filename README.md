# Agentic UI Dev Tool

[![CI](https://github.com/AmrEidAbdelrahman/agentic-ui-dev-tool/actions/workflows/ci.yml/badge.svg)](https://github.com/AmrEidAbdelrahman/agentic-ui-dev-tool/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Click an element in your running app, write what should change, and send it to a coding agent or an issue tracker. Each note carries everything needed to fix it: a screenshot, the URL, the selector, the component and its source file, and the full annotation as JSON.

- **On localhost**, notes go to Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot or any MCP client through a local bridge. The agent fixes the code and the note's pin turns resolved in the browser.
- **On staging or production**, notes become issues in Jira, Azure DevOps, Linear, ClickUp, GitHub, GitLab or Slack, so testers can report UI problems that an agent can fix from the ticket alone.
- **Flows** record a sequence of steps as a video or a DOM replay, with the page's errors and failed requests.

Component and source info comes from React, Vue, Svelte and Angular in development builds, or from [`@agentic-ui/build-plugin`](packages/build-plugin) in production builds.

## Get it

- **Chrome extension** (no code change in your app): [Chrome Web Store](https://chromewebstore.google.com/detail/agentic-ui-dev-tool/lplaekjclclfkalpmajgkbldaidedbld). It works in Edge and Brave too. See the [extension README](packages/extension/README.md) for setup.
- **Claude Code plugin** (connects the extension to Claude Code):
  ```sh
  claude plugin marketplace add https://github.com/AmrEidAbdelrahman/agentic-ui-plugin.git
  claude plugin install agentic-ui@agentic-ui
  ```
- **From source**: see [Development](#development).

> The `@agentic-ui/*` packages are not published to npm yet. The unscoped `agentic-ui` package on npm is unrelated to this project.

## Repository layout

| Path | What it is |
| --- | --- |
| [`packages/core`](packages/core) | Annotation schema, element capture, and the adapter and handler interfaces |
| [`packages/toolbar`](packages/toolbar) | The in-page toolbar: pins, note cards, screenshots, flows |
| [`packages/extension`](packages/extension) | Chrome and Firefox extension that runs the toolbar on any site |
| [`packages/bridge`](packages/bridge) | Local bridge and MCP server between the browser and coding agents |
| [`packages/cli`](packages/cli) | `agentic-ui init` / `pair`: sets up the toolbar and bridge in an app |
| [`packages/adapter-*`](packages) | Read component names and source locations: React, Vue, Svelte, Angular, and `data-*` attributes |
| [`packages/handler-*`](packages) | Send notes: MCP bridge, clipboard, Jira, Azure DevOps, Linear, ClickUp, GitHub, GitLab, Slack |
| [`packages/build-plugin`](packages/build-plugin) | Vite, webpack and Next.js plugin that adds `data-source` / `data-component` for production builds |
| [`fixtures/`](fixtures) | Small apps (React 18/19, Next.js, Vue, Svelte, Angular, a demo app) used by the end-to-end tests |
| [`docs/connectors/`](docs/connectors) | Setup guides for each issue tracker |
| [`docs/design/`](docs/design) | Research notes, such as how React source locations are found |

## Development

Requires Node.js 20+ and pnpm (via Corepack).

```sh
corepack enable
pnpm install
pnpm build        # build all packages
pnpm typecheck
pnpm test         # unit tests (Vitest)
```

To try the extension, run `pnpm --filter @agentic-ui/extension build`, open `chrome://extensions`, turn on Developer mode, click **Load unpacked**, and choose `packages/extension/dist`. For Firefox, build with `node packages/extension/build.mjs --firefox` (see [FIREFOX.md](packages/extension/FIREFOX.md)).

See [CONTRIBUTING.md](CONTRIBUTING.md) for tests, fixtures and conventions.

## License

The code is [MIT](LICENSE) licensed. The name "Agentic UI Dev Tool" and its logo are not covered by the license; see [TRADEMARKS.md](TRADEMARKS.md) before publishing a fork.
