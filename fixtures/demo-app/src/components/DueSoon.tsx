const items = [
  { name: 'Harbor & Pine', meta: 'INV-2042 · Nov 24', icon: '▦', tone: 'peach' },
  { name: 'Fieldnote Press', meta: 'INV-2043 · Nov 25', icon: '◉', tone: 'lilac' },
  { name: 'Saltmarsh Cycles', meta: 'INV-2044 · Nov 27', icon: '✺', tone: 'lime' },
  { name: 'Quayside Dental', meta: 'INV-2038 · Nov 28', icon: '❖', tone: 'cream' },
];

export function DueSoon() {
  return (
    <div className="card">
      <div className="card-head"><h2>Due this week</h2></div>
      <div className="list">
        {items.map((i) => (
          <div key={i.name} className="list-row">
            <span className={`icon-tile sm ${i.tone}`}>{i.icon}</span>
            <div className="grow"><div className="row-title">{i.name}</div><div className="muted xs">{i.meta}</div></div>
            <span className="round-btn">›</span>
          </div>
        ))}
      </div>
    </div>
  );
}
