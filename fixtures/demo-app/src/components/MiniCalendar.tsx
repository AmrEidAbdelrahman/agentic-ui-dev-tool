// November 2026 starts on a Sunday and has 30 days.
const cells = [
  ...Array.from({ length: 30 }, (_, i) => ({ d: i + 1, out: false })),
  ...Array.from({ length: 5 }, (_, i) => ({ d: i + 1, out: true })),
];

export function MiniCalendar() {
  return (
    <div className="card cal">
      <div className="cal-head"><span className="round-btn">‹</span><b>November, 2026</b><span className="round-btn">›</span></div>
      <div className="cal-grid">
        {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((w, i) => <span key={i} className="cal-dow">{w}</span>)}
        {cells.map((c, i) => <span key={i} className={c.out ? 'out' : c.d === 21 ? 'today' : ''}>{c.d}</span>)}
      </div>
    </div>
  );
}
