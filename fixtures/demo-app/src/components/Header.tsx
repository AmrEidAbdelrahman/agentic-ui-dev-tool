import { useState } from 'react';
import { Button } from './Button';
import { NewInvoiceModal } from './NewInvoiceModal';

export function Header({ title }: { title: string }) {
  const [open, setOpen] = useState(false);
  return (
    <header className="header">
      <h1>{title}</h1>
      <div className="header-actions">
        <input className="search pill-search" placeholder="Search invoices" />
        <Button testId="export-csv">Export CSV</Button>
        <Button variant="primary" testId="new-invoice" size="lg" onClick={() => setOpen(true)}><span aria-hidden="true" className="btn-icon">+</span>New invoice</Button>
        <div className="avatar">JR</div>
      </div>
      {open && <NewInvoiceModal onClose={() => setOpen(false)} />}
    </header>
  );
}
