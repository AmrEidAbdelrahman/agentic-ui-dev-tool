export interface StackFrame {
  fn?: string;
  url: string;
  line: number;   // 1-based
  column: number; // 1-based
}

const V8 = /^\s*at (?:(?:async |new )?(.*?) \()?(.+?):(\d+):(\d+)\)?$/;
const GECKO = /^(.*?)@(.+?):(\d+):(\d+)$/;

/** Frames that create the element rather than call it (jsxDEV, createElement, Flight's fake frame). */
const CREATION_FN = /(^|\.)(jsxs?DEV|jsxs?|jsxWithValidation\w*|createElement|fakeJSXCallSite)$/;
/** React marks where a component's render starts; frames below it are React internals. */
const BOTTOM_FRAME = /react[_-]stack[_-]bottom[_-]frame/;

/**
 * Parses an element-creation stack (React 19's fiber._debugStack) into the frames
 * between the JSX call and the start of the render. The first frame is
 * normally the component that rendered the element.
 */
export function parseStack(stack: string): StackFrame[] {
  const frames: StackFrame[] = [];
  for (const raw of stack.split('\n')) {
    if (BOTTOM_FRAME.test(raw)) break;
    const m = raw.match(V8) ?? raw.trim().match(GECKO);
    if (!m) continue;
    const [, fn, url, line, column] = m;
    if (!url || url === 'native' || url === '<anonymous>') continue;
    if (fn && CREATION_FN.test(fn)) continue;
    const frame: StackFrame = { url, line: Number(line), column: Number(column) };
    if (fn) frame.fn = fn;
    frames.push(frame);
  }
  return frames;
}

/** Server Component frames, e.g. about://React/Server/file:///…/chunk.js?3 */
export function isServerFrame(url: string): boolean {
  return /^(about|rsc):\/\/React\/Server\//.test(url);
}

/** The file:// URL of the compiled server chunk a Server Component frame points at. */
export function serverFrameFile(url: string): string {
  return url.replace(/^(about|rsc):\/\/React\/Server\//, '').replace(/\?\d+$/, '');
}
