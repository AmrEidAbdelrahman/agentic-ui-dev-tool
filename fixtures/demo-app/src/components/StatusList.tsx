const items = [
  { name: 'Northlight Studio', meta: 'Nov 16, 10:30 AM', status: 'Overdue', icon: '◆', tone: 'peach' },
  { name: 'Harbor & Pine', meta: 'Nov 18, 12:45 PM', status: 'Paid', icon: '◎', tone: 'lime' },
  { name: 'Quayside Dental', meta: 'Nov 24, 11:00 AM', status: 'Draft', icon: '❖', tone: 'cream' },
];

export function StatusList() {
  return (
    <div>
      <div className="card-head"><h2>Payments</h2><span className="plus">+</span></div>
      <div className="list">
        {items.map((i) => (
          <div key={i.name} className="card list-row">
            <span className={`icon-tile sm ${i.tone}`}>{i.icon}</span>
            <div className="grow"><div className="row-title">{i.name}</div><div className="muted xs">{i.meta}</div></div>
            <span className={`status ${i.status.toLowerCase()}`}>{i.status}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
