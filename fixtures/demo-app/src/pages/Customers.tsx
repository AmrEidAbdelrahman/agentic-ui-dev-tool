import { Button } from '../components/Button';
import { CustomerCard } from '../components/CustomerCard';

const customers = [
  { name: 'Harbor & Pine', contact: 'Maya Lindqvist', spend: '$18,240', invoices: 14, tone: 'teal' },
  { name: 'Northlight Studio', contact: 'Omar Haddad', spend: '$12,905', invoices: 9, tone: 'violet' },
  { name: 'Copperfield Bakery', contact: 'Ines Duarte', spend: '$6,480', invoices: 22, tone: 'amber' },
  { name: 'Quayside Dental', contact: 'Kenji Mori', spend: '$9,770', invoices: 7, tone: 'rose' },
  { name: 'Fieldnote Press', contact: 'Ada Okafor', spend: '$4,115', invoices: 5, tone: 'blue' },
  { name: 'Saltmarsh Cycles', contact: 'Luca Romano', spend: '$11,060', invoices: 12, tone: 'green' },
];

export function Customers() {
  return (
    <div className="content">
      <div className="toolbar-row">
        <input className="search" placeholder="Search customers" data-testid="customer-search" />
        <Button variant="primary" testId="add-customer">Add customer</Button>
      </div>
      <section className="grid">
        {customers.map((c) => <CustomerCard key={c.name} {...c} />)}
      </section>
    </div>
  );
}
