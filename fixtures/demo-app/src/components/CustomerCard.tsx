export function CustomerCard({ name, contact, spend, invoices, tone }: { name: string; contact: string; spend: string; invoices: number; tone: string }) {
  const initials = name.split(/\s+/).filter((w) => /^[A-Z]/.test(w)).map((w) => w[0]).slice(0, 2).join('');
  return (
    <div className="card customer">
      <div className={`logo-tile ${tone}`}>{initials}</div>
      <div className="cust-name">{name}</div>
      <div className="muted small">{contact}</div>
      <div className="cust-meta"><span><b>{spend}</b> lifetime</span><span>{invoices} invoices</span></div>
    </div>
  );
}
