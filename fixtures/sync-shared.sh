#!/bin/sh
# Copies the shared components into each fixture. A copy (not an import from
# ../shared) keeps every fixture resolving its own React version.
cd "$(dirname "$0")"
for app in vite-react18 vite-react19 next-app; do
  rm -rf "$app/src/shared" && mkdir -p "$app/src" && cp -r shared "$app/src/shared"
done
