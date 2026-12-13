import { decodeDataUrl, extractSourceMappingUrl, parseSourceMap, type SourceMap } from './sourcemap.js';
import { isServerFrame, parseStack, type StackFrame } from './stack.js';
import { isLibraryPath, toProjectPath, type PathOptions } from './paths.js';

export interface Location { file: string; line: number; column?: number }

/** Maps Server Component frames, which point at files only the dev server's machine can read. */
export type ServerFrameResolver = (frames: StackFrame[]) => Promise<Array<Location | null>>;

/** 'library' when every frame is dependency code; null when nothing could be resolved. */
export type FrameResult = Location | 'library' | null;

type Fetch = (url: string) => Promise<{ ok: boolean; text(): Promise<string> }>;

/** Loads and caches the source map for each script URL. */
export class ScriptMaps {
  private readonly cache = new Map<string, Promise<SourceMap | null>>();

  constructor(private readonly fetchText: Fetch) {}

  get(scriptUrl: string): Promise<SourceMap | null> {
    let p = this.cache.get(scriptUrl);
    if (!p) {
      p = this.load(scriptUrl).catch(() => null);
      this.cache.set(scriptUrl, p);
    }
    return p;
  }

  has(scriptUrl: string): boolean {
    return this.cache.has(scriptUrl);
  }

  private async load(scriptUrl: string): Promise<SourceMap | null> {
    const res = await this.fetchText(scriptUrl);
    if (!res.ok) return null;
    const ref = extractSourceMappingUrl(await res.text());
    if (!ref) return null;
    if (ref.startsWith('data:')) return parseSourceMap(JSON.parse(decodeDataUrl(ref)), scriptUrl);
    const mapUrl = new URL(ref, scriptUrl).href;
    const mapRes = await this.fetchText(mapUrl);
    return mapRes.ok ? parseSourceMap(JSON.parse(await mapRes.text()), mapUrl) : null;
  }
}

export class StackResolver {
  private readonly cache = new Map<string, Promise<FrameResult>>();

  constructor(
    private readonly maps: ScriptMaps,
    private readonly paths: PathOptions,
    private readonly resolveServerFrames?: ServerFrameResolver,
  ) {}

  /** The first frame of an element-creation stack that maps to app code. */
  firstAppFrame(stack: string): Promise<FrameResult> {
    let p = this.cache.get(stack);
    if (!p) {
      p = this.resolve(parseStack(stack)).catch(() => null);
      this.cache.set(stack, p);
    }
    return p;
  }

  private async resolve(frames: StackFrame[]): Promise<FrameResult> {
    const serverFrames = frames.filter((f) => isServerFrame(f.url));
    const serverResults =
      serverFrames.length > 0 && this.resolveServerFrames
        ? await this.resolveServerFrames(serverFrames).catch(() => [])
        : [];
    let unknown = false;

    for (const frame of frames) {
      let loc: Location | null = null;
      if (isServerFrame(frame.url)) {
        const r = serverResults[serverFrames.indexOf(frame)];
        if (r) loc = { ...r, file: toProjectPath(r.file, this.paths) };
      } else if (/^https?:/.test(frame.url)) {
        const map = await this.maps.get(frame.url);
        const pos = map?.originalPositionFor(frame.line, frame.column);
        // Unmapped frames are unknown: a bundle chunk's URL says nothing about the source file.
        if (pos) loc = { file: toProjectPath(pos.source, this.paths), line: pos.line, column: pos.column };
      }
      if (!loc) { unknown = true; continue; }
      if (isLibraryPath(loc.file)) continue;
      return loc;
    }
    return unknown ? null : 'library';
  }
}
