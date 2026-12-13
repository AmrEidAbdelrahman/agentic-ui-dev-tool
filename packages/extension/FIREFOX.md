# Firefox (addons.mozilla.org)

## Build the add-on and its source

```sh
cd packages/extension
node build.mjs --firefox --zip
```

This writes two files:

- `agentic-ui-extension-<version>-firefox.zip`: upload this as the add-on.
- `agentic-ui-extension-<version>-firefox-source.zip`: upload this when AMO asks for source code. It holds the repo's tracked files as they are now.

Run `npx web-ext lint -s dist-firefox` before uploading. It should report 0 errors and 0 warnings.

The add-on ID `{4f6b8a2e-7c1d-4e9a-b3f5-2d8c6e0a9b17}` is set in `build.mjs` (`GECKO_ID`). Never change it: AMO ties the listing and every update to it.

## What differs from Chrome

Both browsers build from the same source. In the Firefox build `__FIREFOX__` is true, and:

- **Flow records a replay, not a video.** Firefox has no `tabCapture`, so Flow records the page itself (rrweb): every click is a step, the page's problems are logged, and the flow page plays the replay. There is no Video / Video + replay choice. Like any replay, it needs screenshots on for the site; where they're off there's no Flow button. Styles a page adds later through `insertRule` (CSS-in-JS) can be missing from the replay until its next full snapshot.
- **The notes sidebar opens from a shortcut or a menu, not from the toolbar.** Firefox opens an add-on's sidebar only from the add-on's own user actions, never from a click on the page. Press Alt+Shift+N (change it in about:addons > Manage Extension Shortcuts), right-click the page and choose "Show Agentic UI notes", or use the toolbar icon's right-click menu. Each opens the sidebar on that site's notes. The toolbar's Notes button shows the toolbar's own list of notes, and the toolbar tour doesn't go on to the side panel.
- **No Chrome built-in AI.** Improve works with an API key or a paired coding agent.
- **Agent permission requests have no Allow/Deny buttons in the notification.** Clicking the notification opens the note, and you answer on its pin.
- Background is an event page (`background.scripts`) instead of a service worker.
- Requires Firefox 140 or later (142 on Android): the first versions that support `data_collection_permissions`.

## Notes for AMO reviewers (paste into "Notes to reviewer")

> Built from TypeScript with esbuild. All code is bundled from the included source; nothing is loaded remotely.
>
> Build environment: Node 22, pnpm 12 (via `corepack enable`), Linux or macOS with `zip` installed.
>
> 1. `corepack enable && pnpm install --frozen-lockfile` at the repository root
> 2. `cd packages/extension && node build.mjs --firefox`
> 3. The add-on is in `packages/extension/dist-firefox/`
>
> The extension asks for host access only to the sites the user turns it on for (optional host permissions). It sends data only to services the user configures: their own Jira, Azure DevOps, Linear, GitHub, GitLab or Slack, or a coding agent bridge on localhost. There is no developer server, analytics or telemetry.

## Listing

Reuse the Chrome Web Store listing text, but say Flow records a replay of the page (no video), and remove the `tabCapture`, `offscreen` and `sidePanel` permission justifications.

- **Category:** Developer Tools
- **License:** MIT
- **Privacy policy:** the same as Chrome's (`PRIVACY.md`)
- **Data collection:** the manifest declares `websiteContent` as required. Notes carry page text, element details and screenshots to the tracker the user sends them to.
