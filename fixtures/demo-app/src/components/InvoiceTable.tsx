const rows = [
  { id: 'INV-2041', customer: 'Harbor & Pine', contact: 'Maya Lindqvist', left: '$0.00', paid: 100, tone: 'lilac' },
  { id: 'INV-2040', customer: 'Northlight Studio', contact: 'Omar Haddad', left: '$1,180.00', paid: 45, tone: 'peach' },
  { id: 'INV-2039', customer: 'Copperfield Bakery', contact: 'Ines Duarte', left: '$160.00', paid: 75, tone: 'lime' },
];

function Ring({ pct }: { pct: number }) {
  const c = 2 * Math.PI * 9;
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" className="ring">
      <circle cx="12" cy="12" r="9" fill="none" stroke="#eef0e8" strokeWidth="3" />
      <circle cx="12" cy="12" r="9" fill="none" stroke="#22c55e" strokeWidth="3" strokeLinecap="round"
        strokeDasharray={`${(pct / 100) * c} ${c}`} transform="rotate(-90 12 12)" />
    </svg>
  );
}

export function InvoiceTable() {
  return (
    <div className="table-card">
      <div className="card-head"><h2>Invoices in progress</h2><div className="head-tools"><span className="chip">Active ⌄</span><span className="plus">+</span></div></div>
      <div className="list">
        {rows.map((r) => (
          <div key={r.id} className="card inv-row">
            <span className={`icon-tile ${r.tone}`}>{r.customer[0]}</span>
            <div className="grow"><div className="row-title">{r.customer} <span className="muted mono">{r.id}</span></div><div className="muted xs">{r.contact}</div></div>
            <div className="grow"><div className="muted xs">Remaining</div><div className="row-title">{r.left}</div></div>
            <div className="paid"><Ring pct={r.paid} /><b>{r.paid}%</b></div>
          </div>
        ))}
      </div>
    </div>
  );
}
