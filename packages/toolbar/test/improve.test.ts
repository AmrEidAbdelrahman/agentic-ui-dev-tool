import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_RULES, normalizeRules, type Annotation, type ImproveDraft } from '@agentic-ui/core';
import { init, MARKER_ATTRIBUTE, type ImproveHost, type ImproveSettings } from '../src/index.js';

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

const draft: ImproveDraft = {
  report: {
    title: 'Apply filters button too narrow', expected: 'Full width below 640px', actual: 'Fixed 120px', steps: ['Open filters'],
    severity: 'Minor', severityReason: 'Cosmetic', type: 'Visual', by: 'Test model',
  },
};

function setup(o: { settings?: Partial<ImproveSettings>; run?: ImproveHost['run']; enrich?: (a: Annotation) => Promise<Annotation> } = {}) {
  localStorage.clear();
  document.body.innerHTML = '<button>Go</button>';
  const settings: ImproveSettings = { rules: normalizeRules(DEFAULT_RULES), model: { label: 'Test model', privacy: 'Sends the note to Test.' }, ...o.settings };
  const run = vi.fn(o.run ?? (async () => structuredClone(draft)));
  const enrich = vi.fn(o.enrich ?? (async (a: Annotation) => ({ ...a, build: { env: 'staging' as const } })));
  const tb = init({ improve: { settings: async () => settings, run }, enrich });
  return { tb, run, enrich };
}

async function openNote(text: string) {
  const btn = document.querySelector('button')!;
  btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, composed: true }));
  btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, composed: true }));
  await tick();
  const root = document.querySelector('agentic-ui-toolbar')!.shadowRoot!;
  const textarea = root.querySelector('textarea')!;
  textarea.value = text;
  textarea.dispatchEvent(new Event('input'));
  return root;
}

const click = (root: ShadowRoot, action: string) => root.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!.click();

describe('Improve in the note popover', () => {
  afterEach(() => { document.documentElement.removeAttribute(MARKER_ATTRIBUTE); document.querySelectorAll('agentic-ui-toolbar').forEach((n) => n.remove()); });

  it('drafts from the enriched note, shows the draft, and Use this saves it with the comment kept', async () => {
    const { tb, run, enrich } = setup();
    tb.setAnnotating(true);
    const root = await openNote('button too small');
    expect(root.querySelector('[data-action="improve"]')?.getAttribute('title')).toContain('Sends the note to Test.');
    click(root, 'improve');
    await tick();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toMatchObject({ comment: 'button too small', build: { env: 'staging' } });
    expect(root.querySelector('.imp-title')?.textContent).toBe('Apply filters button too narrow');
    expect(root.querySelector<HTMLSelectElement>('.imp-sev')?.value).toBe('Minor');
    expect(root.querySelector('.imp-chip')?.getAttribute('title')).toBe('Cosmetic');
    expect(root.querySelector('.imp-orig')?.textContent).toContain('button too small');
    click(root, 'improve-use');
    await tick();
    const a = tb.annotations[0]!;
    expect(a.comment).toBe('button too small');
    expect(a.report).toMatchObject({ title: 'Apply filters button too narrow', severity: 'Minor', expected: 'Full width below 640px' });
    // The default rules map Minor to each tracker.
    expect(a.report?.trackers?.jira).toBe('Medium');
    // Captured once, for the draft: saving didn't capture again.
    expect(enrich).toHaveBeenCalledTimes(1);
    tb.destroy();
  });

  it('Keep mine saves the comment alone; Edit opens the draft in the form', async () => {
    const { tb } = setup();
    tb.setAnnotating(true);
    let root = await openNote('mine');
    click(root, 'improve');
    await tick();
    click(root, 'improve-keep');
    expect(root.querySelector('textarea')!.value).toBe('mine');
    click(root, 'save-note');
    await tick();
    expect(tb.annotations[0]?.report).toBeUndefined();

    root = await openNote('edit me');
    click(root, 'improve');
    await tick();
    click(root, 'improve-edit');
    const expected = root.querySelector<HTMLTextAreaElement>('[data-report="expected"]')!;
    expect(expected.value).toBe('Full width below 640px');
    expected.value = 'Full width on phones';
    expected.dispatchEvent(new Event('input'));
    click(root, 'save-note');
    await tick();
    expect(tb.annotations[1]?.report?.expected).toBe('Full width on phones');
    tb.destroy();
  });

  it('asks the model again with the tester\'s answer when they tap a chip', async () => {
    const run = vi.fn<ImproveHost['run']>()
      .mockResolvedValueOnce({ ...structuredClone(draft), question: 'Only mobile?', options: ['All screens', 'Only mobile'] })
      .mockResolvedValueOnce(structuredClone(draft));
    const { tb } = setup({ run });
    tb.setAnnotating(true);
    const root = await openNote('too small');
    click(root, 'improve');
    await tick();
    const chips = [...root.querySelectorAll<HTMLButtonElement>('.imp-opts .opt')];
    expect(chips.map((c) => c.textContent)).toEqual(['All screens', 'Only mobile', 'Skip']);
    chips[1]!.click();
    await tick();
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1]![1]).toMatchObject({ clarified: { question: 'Only mobile?', answer: 'Only mobile' } });
    expect(root.querySelector('.imp-question')).toBeNull();
    tb.destroy();
  });

  it('shows the error with Try again and Keep mine', async () => {
    const { tb } = setup({ run: async () => { throw new Error('The API key was refused.'); } });
    tb.setAnnotating(true);
    const root = await openNote('x');
    click(root, 'improve');
    await tick();
    expect(root.querySelector('.imp-card.error')?.textContent).toContain('The API key was refused.');
    tb.destroy();
  });

  it('without a model, offers only the form; required sections block saving until filled', async () => {
    const { tb } = setup({ settings: { model: null, rules: normalizeRules({ ...DEFAULT_RULES, required: ['expected', 'actual'] }) } });
    tb.setAnnotating(true);
    const root = await openNote('broken');
    await tick();
    expect(root.querySelector('[data-action="improve"]')).toBeNull();
    const save = root.querySelector<HTMLButtonElement>('[data-action="save-note"]')!;
    expect(save.disabled).toBe(true);
    expect(root.querySelector('.rf-missing')?.textContent).toBe('Your team needs Expected, Actual.');
    for (const [k, v] of [['expected', 'Saves'], ['actual', 'Error 500']]) {
      const el = root.querySelector<HTMLTextAreaElement>(`[data-report="${k}"]`)!;
      el.value = v!;
      el.dispatchEvent(new Event('input'));
    }
    expect(save.disabled).toBe(false);
    save.click();
    await tick();
    expect(tb.annotations[0]?.report).toEqual({ expected: 'Saves', actual: 'Error 500' });
    tb.destroy();
  });

  it('with Improve on every note, Add note drafts first', async () => {
    const { tb, run } = setup({ settings: { rules: normalizeRules({ ...DEFAULT_RULES, improveEvery: true }) } });
    tb.setAnnotating(true);
    const root = await openNote('small');
    click(root, 'save-note');
    await tick();
    expect(run).toHaveBeenCalledTimes(1);
    expect(tb.annotations).toHaveLength(0);
    expect(root.querySelector('.imp-card.ready')).not.toBeNull();
    tb.destroy();
  });
});
