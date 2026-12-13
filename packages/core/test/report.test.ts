import { describe, expect, it } from 'vitest';
import {
  applyRules, DEFAULT_RULES, improveSystem, improveUser, issueDetails, issueTitle, markdownBody, missingSections, normalizeRules,
  noteLead, parseImprove, reportLines, toMarkdown, batchHeading,
  type Annotation, type TeamRules,
} from '../src/index.js';

const note = (extra: Partial<Annotation> = {}): Annotation => ({
  schemaVersion: 1, id: 'n1', createdAt: '2026-11-17T00:00:00Z', comment: 'button too small', status: 'draft',
  page: { url: 'https://shop.test/filters', route: '/filters', title: 'Filters', viewport: { width: 390, height: 844, dpr: 3 }, colorScheme: 'light' },
  target: {
    kind: 'element',
    elements: [{
      selector: '[data-testid="apply"]', tag: 'button', rect: { x: 0, y: 0, width: 120, height: 36 },
      anchors: { text: 'Apply filters', testId: 'apply' }, styles: { width: '120px', 'white-space': 'normal' },
      component: { framework: 'react', name: 'FilterBar', hierarchy: ['App', 'FilterBar'] },
    }],
  },
  ...extra,
});

const rules: TeamRules = normalizeRules({
  ...DEFAULT_RULES,
  severities: [
    { name: 'Critical', definition: 'Blocks checkout.', trackers: { jira: 'Highest', 'azure-devops': '1 - Critical' } },
    { name: 'Minor', definition: 'Looks wrong.', trackers: { jira: 'Low', linear: '4' } },
  ],
});

describe('team rules', () => {
  it('falls back to the defaults for anything missing or malformed', () => {
    const r = normalizeRules({ severities: [{ name: '' }, 3], types: 'x', required: ['expected', 'nope'], improveEvery: 'yes' });
    expect(r.severities).toEqual(DEFAULT_RULES.severities);
    expect(r.types).toEqual(DEFAULT_RULES.types);
    expect(r.required).toEqual(['expected']);
    expect(r.improveEvery).toBe(false);
    expect(r.titleFormat).toBe('{summary}');
  });

  it('names the required sections a report leaves empty', () => {
    const req = { required: ['expected', 'actual', 'steps'] as const };
    expect(missingSections(undefined, { required: [...req.required] })).toEqual(['Expected', 'Actual', 'Steps']);
    expect(missingSections({ expected: 'Full width', actual: ' ', steps: [] }, { required: [...req.required] })).toEqual(['Actual', 'Steps']);
  });

  it('formats a drafted title, spells the severity as the team does and maps it to each tracker', () => {
    const r = applyRules(note(), { title: 'Apply filters button too narrow on mobile', severity: 'minor', type: 'visual', expected: ' ' },
      { ...rules, titleFormat: '[{severity}] {component}: {summary}' });
    expect(r).toEqual({
      title: '[Minor] FilterBar: Apply filters button too narrow on mobile', severity: 'Minor', type: 'Visual', trackers: { jira: 'Low', linear: '4' },
    });
  });

  it('drops a severity the team doesn\'t have, and keeps a typed title as it is', () => {
    const r = applyRules(note(), { title: 'Mine', severity: 'Blocker', severityReason: 'x' }, { ...rules, titleFormat: '{component}: {summary}' }, { formatTitle: false });
    expect(r).toEqual({ title: 'Mine' });
  });

  it('cleans separators left by empty placeholders', () => {
    const r = applyRules(note(), { title: 'Too narrow' }, { ...rules, titleFormat: '[{severity}] {summary}' });
    expect(r.title).toBe('Too narrow');
  });
});

describe('Improve prompt and answer', () => {
  it('gives the model the team\'s severities, the language and the evidence', () => {
    const a = note({ details: { requests: [{ url: '/orders', status: 500, kind: 'fetch', secondsAgo: 2 }] }, screenshot: { dataUrl: 'data:image/png;base64,AAA', rect: { x: 0, y: 0, width: 1, height: 1 } } });
    const sys = improveSystem({ rules: { ...rules, language: 'English' } });
    expect(sys).toContain('exactly one of: Critical, Minor');
    expect(sys).toContain('- Critical: Blocks checkout.');
    expect(sys).toContain('Write every field in English');
    const user = improveUser(a, { rules, flowSteps: ['Open filters'], clarified: { question: 'Mobile only?', answer: 'Yes' } });
    expect(user).toContain("Tester's note: button too small");
    expect(user).toContain('Element styles: width: 120px; white-space: normal');
    expect(user).toContain('/orders');
    expect(user).toContain('1. Open filters');
    expect(user).toContain('The tester answered: Yes');
    expect(user).not.toContain('base64');
    expect(user).not.toContain('ID: ');
  });

  it('reads JSON wrapped in a code fence or words, and applies the rules', () => {
    const text = 'Here you go:\n```json\n{"question":"","options":[],"title":"[UI] Apply filters too narrow.","summary":"s","expected":"Full width below 640px","actual":"Fixed 120px, text wraps","steps":["1. Open /filters","2) Look at the button"],"severity":"minor","severityReason":"Cosmetic","type":"Visual"}\n```';
    const d = parseImprove(text, note(), { rules }, 'Test model');
    expect(d.question).toBeUndefined();
    expect(d.report).toEqual({
      title: 'Apply filters too narrow', summary: 's', expected: 'Full width below 640px', actual: 'Fixed 120px, text wraps',
      steps: ['Open /filters', 'Look at the button'], severity: 'Minor', severityReason: 'Cosmetic', type: 'Visual', by: 'Test model',
      trackers: { jira: 'Low', linear: '4' },
    });
  });

  it('keeps a clarifying question with its chips, unless one was already answered', () => {
    const text = JSON.stringify({ question: 'Full width on all screens, or only mobile?', options: ['All screens', 'Only mobile'], title: 'T', summary: '', expected: '', actual: '', steps: [], severity: 'Minor', severityReason: '', type: '' });
    expect(parseImprove(text, note(), { rules }, 'm')).toMatchObject({ question: 'Full width on all screens, or only mobile?', options: ['All screens', 'Only mobile'] });
    const answered = parseImprove(text, note(), { rules, noQuestion: true, clarified: { question: 'q', answer: 'Only mobile' } }, 'm');
    expect(answered.question).toBeUndefined();
    expect(answered.report?.clarified).toEqual({ question: 'q', answer: 'Only mobile' });
  });

  it('refuses an empty or unreadable answer', () => {
    expect(() => parseImprove('sorry', note(), { rules }, 'm')).toThrow(/JSON/);
    expect(() => parseImprove('{"title":""}', note(), { rules }, 'm')).toThrow(/empty/);
    expect(() => parseImprove('{"title": "cut', note(), { rules }, 'm')).toThrow(/cut off/);
  });
});

describe('a note with ticket fields in issues and for agents', () => {
  const a = note({
    comment: 'الزر صغير',
    report: {
      title: 'Apply filters button too narrow on mobile', summary: 'The Apply filters button is too narrow on small screens.',
      expected: 'Full width below 640px', actual: 'Fixed 120px width, text wraps', steps: ['Open /filters on a phone'],
      severity: 'Minor', type: 'Visual', severityReason: 'Cosmetic', language: 'English', trackers: { jira: 'Low' },
    },
  });

  it('uses the confirmed title and opens with the summary, the tester\'s words underneath', () => {
    expect(issueTitle(a)).toBe('Apply filters button too narrow on mobile');
    expect(noteLead(a)).toBe('The Apply filters button is too narrow on small screens.');
    const d = issueDetails(a);
    expect(d).toContain('Original note: الزر صغير');
    expect(d).toContain('Expected: Full width below 640px');
    expect(d).toContain('Steps:\n- 1. Open /filters on a phone');
    expect(d).toContain('Severity: Minor · Visual (Cosmetic)');
    expect(d).not.toContain('Summary:');
    expect(batchHeading(a, 0)).toBe('1. Apply filters button too narrow on mobile');
  });

  it('keeps the comment line for agents, with the fields after it', () => {
    const md = toMarkdown([a]);
    expect(md).toContain('Comment: الزر صغير\nSummary: The Apply filters button');
    expect(md).toContain('Actual: Fixed 120px width, text wraps');
  });

  it('renders steps as a list in Markdown trackers', () => {
    const body = markdownBody([a], { max: 60000, wrap: 'details', tooLarge: 'x' });
    expect(body.startsWith('The Apply filters button is too narrow')).toBe(true);
    expect(body).toContain('- **Steps:**\n  - `1. Open /filters on a phone`');
  });

  it('leaves notes without fields as they were', () => {
    const plain = note();
    expect(reportLines(plain.report)).toEqual([]);
    expect(noteLead(plain)).toBe('button too small');
    expect(issueTitle(plain)).toBe('[UI] FilterBar "Apply filters": button too small');
    expect(issueDetails(plain)).not.toContain('Original note');
  });
});
