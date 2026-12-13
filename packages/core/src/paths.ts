// Turns source-map sources, _debugSource file names and framework file paths into paths Claude can open.
// The bridge knows the real project root and can do better; this is the
// best effort for when it isn't running.

const MARKERS = ['/src/', '/app/', '/pages/', '/components/', '/lib/'];
const HOME = /^(?:\/home\/[^/]+|\/Users\/[^/]+|[A-Za-z]:\/Users\/[^/]+|\/root)$/;

export interface PathOptions {
  /** Absolute project root; paths under it become relative. */
  projectRoot?: string;
  /** The page origin; same-origin URLs become root-relative paths (Vite). */
  origin?: string;
}

export function toProjectPath(source: string, opts: PathOptions = {}): string {
  let p = source.replace(/[?#].*$/, '');
  try { p = decodeURIComponent(p); } catch { /* keep as is */ }

  p = p
    .replace(/^turbopack:\/\/\/\[project\]\//, '')
    .replace(/^webpack:\/\/[^/]*\/(\.\/)?/, '')
    .replace(/^file:\/\//, '');

  if (/^https?:\/\//.test(p)) {
    const u = new URL(p);
    if (!opts.origin || u.origin === opts.origin) {
      p = u.pathname.startsWith('/@fs/') ? u.pathname.slice(4) : u.pathname.replace(/^\//, '');
    }
  }

  const absolute = p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p);
  if (!absolute) return p;
  const norm = p.replace(/\\/g, '/');
  if (opts.projectRoot) {
    const root = opts.projectRoot.replace(/\\/g, '/').replace(/\/$/, '') + '/';
    if (norm.startsWith(root)) return norm.slice(root.length);
  }
  const nm = norm.lastIndexOf('/node_modules/');
  if (nm >= 0) return norm.slice(nm + 1);
  // Cut at the earliest of the conventional source folders' last occurrences:
  // /home/me/proj/src/app/page.tsx -> src/app/page.tsx
  // A src/ folder holds the others (src/app, src/pages), so the last one wins outright:
  // /home/me/app/src/pages/Orders.vue -> src/pages/Orders.vue, not app/src/...
  const src = norm.lastIndexOf('/src/');
  if (src >= 0) return norm.slice(src + 1);
  // A marker folder right under a home directory is the project itself (~/app, ~/components).
  const cuts = MARKERS.map((m) => norm.lastIndexOf(m)).filter((i) => i >= 0 && !HOME.test(norm.slice(0, i)));
  return cuts.length > 0 ? norm.slice(Math.min(...cuts) + 1) : norm;
}

/** Code that isn't the app's own: dependencies and bundler runtimes. */
export function isLibraryPath(path: string): boolean {
  return (
    /(^|\/)node_modules\//.test(path) ||
    /(^|\/)\.vite\/deps\//.test(path) ||
    path.startsWith('[turbopack]') ||
    path.startsWith('[externals]') ||
    path.startsWith('(webpack)') ||
    /^webpack\/(runtime|bootstrap)/.test(path)
  );
}
