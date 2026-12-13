import { StatCard } from '../components/StatCard';
import { RevenueChart } from '../components/RevenueChart';
import { InvoiceTable } from '../components/InvoiceTable';
import { PlanCard } from '../components/PlanCard';
import { DueSoon } from '../components/DueSoon';
import { MiniCalendar } from '../components/MiniCalendar';
import { StatusList } from '../components/StatusList';

export function Overview() {
  return (
    <div className="dash">
      <div className="content">
        <div>
          <div className="card-head"><h2>This month</h2><a className="link" href="/">View all</a></div>
          <section className="stats">
            <StatCard label="Revenue" value="$48,920" delta="+12.4%" up icon="$" tone="peach" />
            <StatCard label="Outstanding" value="$7,315" delta="9 invoices" icon="◷" tone="lime" overdue="$2,140" />
            <StatCard label="Paid on time" value="94%" delta="+3 pts" up icon="✓" tone="lilac" />
          </section>
        </div>
        <section className="row">
          <RevenueChart />
          <DueSoon />
        </section>
        <InvoiceTable />
      </div>
      <div className="content side">
        <PlanCard />
        <MiniCalendar />
        <StatusList />
      </div>
    </div>
  );
}
