import { describe, expect, it } from 'vitest';
import { annotationToMarkdown, detailLines, type Annotation } from '../src/index.js';

describe('detailLines', () => {
  it('describes each detail in one readable line, with verdicts', () => {
    const lines = detailLines({
      browser: { name: 'Chrome', version: '142', os: 'macOS 15' },
      display: { zoom: 1.25, screen: { width: 1512, height: 982 }, window: { width: 1280, height: 800 }, dpr: 2, touch: false, orientation: 'landscape' },
      requests: [{ url: '/api/orders', status: 500, kind: 'fetch', secondsAgo: 2 }],
      errors: [],
      performance: { loadMs: 3400, lcpMs: 2900, cls: 0.3 },
      element: { accessibility: { role: 'button', name: 'Apply', contrast: 2.8, contrastNeeded: 4.5 }, image: { natural: { width: 1600, height: 1200 }, shown: { width: 400, height: 300 } }, font: { family: 'Inter', status: 'failed' } },
      query: { tab: 'billing' },
      pageValues: { Role: 'admin' },
    });
    expect(lines).toEqual([
      'Browser: Chrome 142 on macOS 15',
      'Display: zoom 125% · window 1280×800 · screen 1512×982 @2x · landscape',
      'Failed requests: /api/orders → 500 (fetch, 2 s ago)',
      'Errors: none since the toolbar opened',
      'Speed: loaded in 3.4 s · LCP 2.9 s (needs work) · layout shift 0.30 (poor)',
      'Accessibility: role button · name "Apply" · contrast 2.8:1 (fails AA, needs 4.5:1)',
      'Image: shown 400×300 from a 1600×1200 file (4.0× larger than needed)',
      "Font: Inter didn't load; a fallback font is shown",
      'URL parameters: tab=billing',
      'Role: admin',
    ]);
    expect(detailLines(undefined)).toEqual([]);
  });

  it('adds a Details list to the markdown every destination uses', () => {
    const a = {
      schemaVersion: 1, id: 'x', createdAt: '', comment: 'Hi', status: 'draft',
      page: { url: 'https://a.test/', title: '', viewport: { width: 1, height: 1, dpr: 1 }, colorScheme: 'light' },
      target: { kind: 'element', elements: [] },
      details: { locale: { language: 'ar-EG', timeZone: 'Africa/Cairo', utcOffset: 'UTC+2' } },
    } as unknown as Annotation;
    expect(annotationToMarkdown(a, 1)).toContain('Details:\n- Language: ar-EG · Africa/Cairo (UTC+2)');
  });
});
