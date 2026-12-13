import { describe, expect, it } from 'vitest';
import { findText } from '../src/textrange.js';

describe('findText', () => {
  it('finds a quote across elements and line breaks, ignoring whitespace differences', () => {
    document.body.innerHTML = '<p id="p">Your  order <b>ships\n   in</b> two days.<script>var ships = 1</script></p>';
    const r = findText(document.getElementById('p')!, 'order ships in two');
    expect(r?.toString()).toBe('order <b>ships\n   in</b> two'.replace(/<\/?b>/g, ''));
  });

  it('returns null when the text is gone, and ignores scripts', () => {
    document.body.innerHTML = '<p id="p">Hello<script>secret words</script></p>';
    expect(findText(document.getElementById('p')!, 'Goodbye')).toBeNull();
    expect(findText(document.getElementById('p')!, 'secret')).toBeNull();
    expect(findText(document.getElementById('p')!, '   ')).toBeNull();
  });

  it('works with right-to-left text', () => {
    document.body.innerHTML = '<p id="p">العنوان <span>صغير جدا</span></p>';
    expect(findText(document.getElementById('p')!, 'العنوان صغير')?.toString()).toBe('العنوان صغير');
  });
});
