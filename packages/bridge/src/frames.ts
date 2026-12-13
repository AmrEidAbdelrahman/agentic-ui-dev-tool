import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isServerFrame, serverFrameFile, type Location, type StackFrame } from '@agentic-ui/adapter-react';
import { parseSourceMap, type SourceMap } from '@agentic-ui/adapter-react/sourcemap';
import { toRelative } from './paths.js';

export const MAX_FRAMES = 100;

/**
 * Maps Server Component stack frames (about://React/Server/file:///…/chunk.js?3)
 * through the source maps beside the compiled chunks. Only reads `.map` files
 * of JavaScript chunks inside the project root.
 */
export class FrameResolver {
  private readonly cache = new Map<string, { mtimeMs: number; map: Promise<SourceMap | null> }>();

  constructor(private readonly root: string) {}

  async resolve(frames: StackFrame[]): Promise<Array<Location | null>> {
    return Promise.all(frames.slice(0, MAX_FRAMES).map((f) => this.resolveOne(f).catch(() => null)));
  }

  private chunkPath(frame: StackFrame): string | null {
    if (!isServerFrame(frame.url)) return null;
    const url = serverFrameFile(frame.url);
    if (!url.startsWith('file://')) return null;
    let file: string;
    try { file = path.resolve(fileURLToPath(decodeURIComponent(url))); } catch { return null; }
    const rel = path.relative(this.root, file);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null; // outside the project
    if (!/\.[cm]?js$/.test(file)) return null;
    return file;
  }

  private async mapFor(chunk: string): Promise<SourceMap | null> {
    const mapPath = `${chunk}.map`;
    const { mtimeMs } = await stat(mapPath);
    const hit = this.cache.get(mapPath);
    if (hit && hit.mtimeMs === mtimeMs) return hit.map;
    const map = readFile(mapPath, 'utf8').then((raw) => parseSourceMap(JSON.parse(raw), pathToFileURL(mapPath).href), () => null);
    this.cache.set(mapPath, { mtimeMs, map });
    return map;
  }

  private async resolveOne(frame: StackFrame): Promise<Location | null> {
    const chunk = this.chunkPath(frame);
    if (!chunk) return null;
    const pos = (await this.mapFor(chunk))?.originalPositionFor(frame.line, frame.column);
    if (!pos) return null;
    return { file: toRelative(pos.source, this.root), line: pos.line, column: pos.column };
  }
}
