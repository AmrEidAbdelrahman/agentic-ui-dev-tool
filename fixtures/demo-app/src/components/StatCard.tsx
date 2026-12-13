export function StatCard({ label, value, delta, up, icon, tone, overdue }: { label: string; value: string; delta: string; up?: boolean; icon: string; tone: string; overdue?: string }) {
  return (
    <div className="card stat">
      <div className="stat-top">
        <span className={`icon-tile ${tone}`}>{icon}</span>
        <div><div className="stat-label">{label}</div><div className="muted small">This month</div></div>
      </div>
      <div className="stat-foot">
        <div><div className="muted xs">Value</div><div className="stat-value">{value}</div>{overdue && <div className="stat-overdue">{overdue} overdue</div>}</div>
        <div><div className="muted xs">Change</div><div className={up ? 'delta up' : 'delta'}>{delta}</div></div>
      </div>
    </div>
  );
}
