// A small source-map reader: VLQ decoding and position lookup, including index
// maps with `sections` (Turbopack). Runs in the browser and in Node (the bridge
// uses it for Server Component frames).

export interface RawSourceMap {
  version: number;
  sources?: Array<string | null>;
  sourceRoot?: string;
  mappings?: string;
  sections?: Array<{ offset: { line: number; column: number }; map?: RawSourceMap }>;
}

/** 1-based line and column, like stack traces. `source` is resolved against the map's URL. */
export interface OriginalPosition { source: string; line: number; column: number }

export interface SourceMap {
  originalPositionFor(line: number, column: number): OriginalPosition | null;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < B64.length; i++) LOOKUP[B64.charCodeAt(i)] = i;

const COMMA = 44;
const SEMICOLON = 59;

/**
 * Decodes `mappings` into one array per generated line. Each segment is four
 * numbers: generated column, source index (-1 if unmapped), original line,
 * original column (all 0-based).
 */
export function decodeMappings(mappings: string): Int32Array[] {
  const lines: Int32Array[] = [];
  let line: number[] = [];
  const fields: number[] = [];
  let genCol = 0, src = 0, oLine = 0, oCol = 0;
  let value = 0, shift = 0;

  const flushSegment = () => {
    if (fields.length === 0) return;
    genCol += fields[0]!;
    if (fields.length >= 4) {
      src += fields[1]!;
      oLine += fields[2]!;
      oCol += fields[3]!;
      line.push(genCol, src, oLine, oCol);
    } else {
      line.push(genCol, -1, 0, 0);
    }
    fields.length = 0;
  };

  for (let i = 0; i <= mappings.length; i++) {
    const ch = i < mappings.length ? mappings.charCodeAt(i) : SEMICOLON;
    if (ch === COMMA || ch === SEMICOLON) {
      flushSegment();
      if (ch === SEMICOLON) {
        lines.push(Int32Array.from(line));
        line = [];
        genCol = 0;
      }
      continue;
    }
    const digit = ch < 128 ? LOOKUP[ch]! : -1;
    if (digit < 0) throw new Error(`invalid source map character at ${i}`);
    value += (digit & 31) * 2 ** shift;
    if (digit & 32) {
      shift += 5;
    } else {
      const negative = value % 2 === 1;
      const magnitude = Math.floor(value / 2);
      fields.push(negative ? -magnitude : magnitude);
      value = 0;
      shift = 0;
    }
  }
  return lines;
}

function resolveSource(source: string, sourceRoot: string | undefined, mapUrl: string): string {
  const joined = sourceRoot && !/^[a-z][\w+.-]*:/i.test(source) ? `${sourceRoot.replace(/\/?$/, '/')}${source}` : source;
  try {
    return new URL(joined, mapUrl).href;
  } catch {
    return joined;
  }
}

class BasicSourceMap implements SourceMap {
  private lines: Int32Array[] | undefined;
  private readonly sources: string[];

  constructor(private readonly raw: RawSourceMap, mapUrl: string) {
    this.sources = (raw.sources ?? []).map((s) => resolveSource(s ?? '', raw.sourceRoot, mapUrl));
  }

  originalPositionFor(line: number, column: number): OriginalPosition | null {
    this.lines ??= decodeMappings(this.raw.mappings ?? '');
    const segs = this.lines[line - 1];
    if (!segs || segs.length === 0) return null;
    const col = column - 1;
    let lo = 0, hi = segs.length / 4 - 1, found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (segs[mid * 4]! <= col) { found = mid; lo = mid + 1; } else { hi = mid - 1; }
    }
    if (found < 0) return null;
    const src = segs[found * 4 + 1]!;
    if (src < 0) return null;
    const source = this.sources[src];
    if (source === undefined) return null;
    return { source, line: segs[found * 4 + 2]! + 1, column: segs[found * 4 + 3]! + 1 };
  }
}

class IndexSourceMap implements SourceMap {
  private readonly sections: Array<{ line: number; column: number; map: SourceMap }>;

  constructor(raw: RawSourceMap, mapUrl: string) {
    this.sections = (raw.sections ?? [])
      .filter((s) => s.map)
      .map((s) => ({ line: s.offset.line, column: s.offset.column, map: parseSourceMap(s.map!, mapUrl) }));
  }

  originalPositionFor(line: number, column: number): OriginalPosition | null {
    const l = line - 1, c = column - 1;
    let hit: (typeof this.sections)[number] | undefined;
    for (const s of this.sections) {
      if (s.line < l || (s.line === l && s.column <= c)) hit = s;
      else break;
    }
    if (!hit) return null;
    const relLine = l - hit.line + 1;
    const relCol = l === hit.line ? c - hit.column + 1 : column;
    return hit.map.originalPositionFor(relLine, relCol);
  }
}

/** `mapUrl` is the URL the map was loaded from (or the script URL for inline maps). */
export function parseSourceMap(raw: RawSourceMap, mapUrl: string): SourceMap {
  return raw.sections ? new IndexSourceMap(raw, mapUrl) : new BasicSourceMap(raw, mapUrl);
}

/** The last `sourceMappingURL` comment in a script. */
export function extractSourceMappingUrl(code: string): string | null {
  const re = /\/\/[#@][ \t]*sourceMappingURL=([^\s'"]+)/g;
  let last: string | null = null;
  for (let m = re.exec(code); m; m = re.exec(code)) last = m[1] ?? null;
  return last;
}

export function decodeDataUrl(url: string): string {
  const comma = url.indexOf(',');
  const meta = url.slice(5, comma);
  const data = url.slice(comma + 1);
  if (!meta.endsWith(';base64')) return decodeURIComponent(data);
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
