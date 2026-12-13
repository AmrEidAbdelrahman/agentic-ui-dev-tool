import { describe, expect, it } from 'vitest';
import { ACTIVE_GAP_MAX, activityClock, isActivity, KEPT_ACTIVE_MS, KEPT_BYTES_MAX, keptToDrop, sliceReplay } from '../src/flow/messages.js';

describe('keptToDrop', () => {
  // start is only an order here: clock time plays no part.
  const piece = (start: number, active = 30_000, bytes = 1000) => ({ start, bytes, active });

  it('keeps the newest pieces up to 3 minutes of activity, and the one that reaches it', () => {
    const pieces = [1, 2, 3, 4, 5, 6, 7, 8].map((s) => piece(s));
    // Newest first: 8..3 make 180 s exactly; 2 and 1 go.
    expect(keptToDrop(pieces).sort()).toEqual([1, 2]);
    expect(KEPT_ACTIVE_MS).toBe(180_000);
  });

  it('ignores how long ago the pieces were: an idle tab keeps what came before', () => {
    const pieces = [piece(0, 60_000), piece(10 * 60_000, 60_000), piece(60 * 60_000, 10_000)];
    expect(keptToDrop(pieces)).toEqual([]);
  });

  it('drops the oldest pieces when over the size cap, never the newest', () => {
    const big = KEPT_BYTES_MAX / 2 + 1;
    expect(keptToDrop([piece(1, 10_000, big), piece(2, 10_000, big), piece(3, 10_000, big)]).sort()).toEqual([1, 2]);
    expect(keptToDrop([piece(1, 10_000, KEPT_BYTES_MAX * 2)])).toEqual([]);
  });
});

describe('activityClock', () => {
  const ev = (timestamp: number, source?: number) => (source === undefined ? { type: 3, timestamp, data: { source: 0 } } : { type: 3, timestamp, data: { source } });

  it('counts only the tester acting', () => {
    expect(isActivity({ type: 3, data: { source: 2 } })).toBe(true);
    expect(isActivity({ type: 4 })).toBe(true);
    expect(isActivity({ type: 3, data: { source: 0 } })).toBe(false);
  });

  it('shortens pauses between actions, and maps both ways', () => {
    // Click at 0, another 10 minutes later, a DOM change 1 s after.
    const c = activityClock([ev(0, 2), ev(600_000, 2), ev(601_000)]);
    expect(c.total).toBe(ACTIVE_GAP_MAX + 1000);
    expect(c.pos(600_000)).toBe(ACTIVE_GAP_MAX);
    expect(c.at(ACTIVE_GAP_MAX)).toBe(600_000);
    expect(c.pos(601_000)).toBe(ACTIVE_GAP_MAX + 1000);
  });
});

describe('sliceReplay', () => {
  const ev = (type: number, timestamp: number, data: Record<string, unknown> = {}) => ({ type, timestamp, data });
  // Two pieces (snapshots at 0 and 30 s); the range starts at 40 s.
  const events = [
    ev(4, 0), ev(2, 1), ev(3, 5_000, { source: 0 }),
    ev(4, 30_000), ev(2, 30_001),
    ev(3, 32_000, { source: 0, texts: [{ id: 1, value: 'a' }] }), // the page changing: kept, at the start
    ev(3, 33_000, { source: 1 }), ev(3, 34_000, { source: 2, type: 2 }), // pointer in the lead-in: dropped
    ev(5, 35_000, { tag: 'agentic-ui-problem' }), // problems: taken separately
    ev(3, 41_000, { source: 2, type: 2 }), ev(3, 50_000, { source: 0 }), ev(3, 70_000, { source: 0 }),
  ];

  it('starts exactly at `from`: the lead-in from the snapshot is folded into it', () => {
    const out = sliceReplay(events, 40_000, 60_000);
    expect(out.map((e) => [e.type, e.timestamp])).toEqual([[4, 40_000], [2, 40_000], [3, 40_000], [3, 41_000], [3, 50_000]]);
    expect(out[0]!.timestamp).toBe(40_000);
  });

  it('is empty when nothing before the end has a snapshot', () => {
    expect(sliceReplay([ev(3, 1, { source: 0 })], 0, 10)).toEqual([]);
  });
});
