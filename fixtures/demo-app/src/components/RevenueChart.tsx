import { useState } from 'react';

const months = ['Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov'];
const values = [31, 35, 22, 49, 28, 43];
const ON = 3;
const filters = ['All months', ...months];

export function RevenueChart() {
  const max = 55;
  const [filter, setFilter] = useState('All months');

  function onFilter(month: string) {
    setFilter(month);
    // Mock: the request fails with a 500, visible only in the Network tab.
    if (month !== 'All months') fetch(`/api/revenue?month=${month}`).catch(() => {});
  }

  return (
    <div className="card chart">
      <div className="card-head"><h2>Revenue</h2><select className="chip" value={filter} onChange={(e) => onFilter(e.target.value)} data-testid="revenue-filter">
          {filters.map((f) => <option key={f}>{f}</option>)}
        </select></div>
      <div className="trend"><span className="trend-icon">↗</span><b>+12.4%</b><span className="muted xs">Increase than last month</span></div>
      <div className="plot">
        <div className="axis">{['50k', '40k', '30k', '20k', '10k'].map((t) => <span key={t}>{t}</span>)}</div>
        <div className="bars">
          {values.map((v, i) => (
            <div key={months[i]} className="bar-col">
              <div className="bar" style={{ height: `${(v / max) * 100}%` }} data-on={i === ON || undefined}>
                {i === ON && <span className="tip">${v},120<br /><small>{months[i]} 2026</small></span>}
              </div>
              <div className="muted xs">{months[i]}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
