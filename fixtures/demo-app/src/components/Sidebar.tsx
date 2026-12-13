const items = [
  { id: 'overview', label: 'Dashboard', href: '/', icon: '▦' },
  { id: 'invoices', label: 'Invoices', href: '/', icon: '▤' },
  { id: 'customers', label: 'Customers', href: '/customers', icon: '◎' },
  { id: 'payouts', label: 'Payouts', href: '/', icon: '⇄' },
  { id: 'reminders', label: 'Reminders', href: '/', icon: '◔', badge: 2 },
  { id: 'reports', label: 'Reports', href: '/', icon: '▥' },
  { id: 'settings', label: 'Settings', href: '/', icon: '⚙' },
];

export function Sidebar({ active }: { active: string }) {
  return (
    <aside className="sidebar">
      <div className="brand"><span className="mark" />Tidewell</div>
      <nav>
        {items.map((i) => (
          <a key={i.id} href={i.href} className={i.id === active ? 'nav on' : 'nav'}>
            <span className="nav-icon">{i.icon}</span>{i.label}
            {i.badge ? <span className="badge">{i.badge}</span> : null}
          </a>
        ))}
      </nav>
      <div className="promo">
        <span className="promo-arrow">↗</span>
        <div className="promo-text">Get paid faster with the mobile app</div>
      </div>
    </aside>
  );
}
