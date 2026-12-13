# Security policy

## Reporting a vulnerability

Please report security issues privately through [GitHub's private vulnerability reporting](https://github.com/AmrEidAbdelrahman/agentic-ui-dev-tool/security/advisories/new). Don't open a public issue.

Include what you found, how to reproduce it, and the version (for the extension, the version shown on `chrome://extensions`). You should get a reply within a week.

## Scope

Areas of particular interest:

- The local bridge (`packages/bridge`): pairing, the HTTP and MCP endpoints, and what a web page can reach.
- The extension's handling of tracker tokens and API keys (`packages/extension`, `packages/handler-*`).
- Content captured in screenshots, replays and annotations, and how it is masked.

## Supported versions

Only the latest release of the extension and the latest commit on `main` receive fixes.
