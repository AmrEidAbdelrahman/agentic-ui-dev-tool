// Hashed classes (CSS Modules, styled-components, Emotion) can't be found by
// searching the codebase, so they are dropped from grep anchors and selectors.

const GENERATOR_PATTERNS: RegExp[] = [
  /^sc-/,                          // styled-components component id
  /^css-[a-z0-9]+(-[\w-]+)?$/i,    // Emotion: css-1x2y3z or css-1x2y3z-Label
  /^_[\w-]+_[a-z0-9]{5,}(_\d+)?$/i, // Vite CSS Modules: _button_1x2y3_4
  /__[a-z0-9_-]{5,}$/i,            // Next.js / css-loader CSS Modules: Button_primary__a1B2c
];

/** A trailing segment of 5+ alphanumerics that mixes letters and digits, e.g. "a1b2c". */
function hasHashSegment(cls: string): boolean {
  const segments = cls.split(/[-_]/);
  const last = segments[segments.length - 1] ?? '';
  return /^[a-z0-9]{5,}$/i.test(last) && /[a-z]/i.test(last) && /\d/.test(last);
}

export function isHashedClass(cls: string): boolean {
  return GENERATOR_PATTERNS.some((re) => re.test(cls)) || hasHashSegment(cls);
}

export function stableClassNames(el: Element): string[] {
  return Array.from(el.classList).filter((c) => c.length > 0 && !isHashedClass(c));
}
