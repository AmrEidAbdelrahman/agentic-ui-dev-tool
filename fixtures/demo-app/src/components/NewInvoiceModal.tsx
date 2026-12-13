import { useState, type FormEvent } from 'react';
import { Button } from './Button';

type Line = { description: string; qty: number; rate: number };

const money = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

export function NewInvoiceModal({ onClose }: { onClose: () => void }) {
  const [customer, setCustomer] = useState('Harbor & Pine Studio');
  const [email, setEmail] = useState('billing@harborpine.co');
  const [due, setDue] = useState('2026-12-15');
  const [lines, setLines] = useState<Line[]>([
    { description: 'Brand refresh — phase 2', qty: 1, rate: 2400 },
    { description: 'Illustration set', qty: 6, rate: 120 },
  ]);
  const [status, setStatus] = useState<'idle' | 'saving' | 'error'>('idle');
  const [error, setError] = useState('');

  const total = lines.reduce((sum, l) => sum + l.qty * l.rate, 0);
  const update = (i: number, patch: Partial<Line>) => setLines(ls => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function save(e: FormEvent) {
    e.preventDefault();
    setStatus('saving');
    setError('');
    try {
      const res = await fetch('/api/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customer, email, due, lines, total }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(`${res.status} ${body.message ?? res.statusText}`);
      }
      onClose();
    } catch (err) {
      console.error('Failed to save invoice', err);
      setError(err instanceof Error ? err.message : String(err));
      setStatus('error');
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal card" data-testid="new-invoice-modal" onClick={e => e.stopPropagation()} onSubmit={save}>
        <div className="card-head"><h2>New invoice</h2><button type="button" className="modal-x" aria-label="Close" onClick={onClose}>×</button></div>

        <div className="form-grid">
          <label>Customer<input value={customer} onChange={e => setCustomer(e.target.value)} required /></label>
          <label>Billing email<input type="email" value={email} onChange={e => setEmail(e.target.value)} required /></label>
          <label>Due date<input type="date" value={due} onChange={e => setDue(e.target.value)} required /></label>
        </div>

        <table className="lines">
          <thead><tr><th>Item</th><th>Qty</th><th>Rate</th><th>Amount</th><th /></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td><input value={l.description} onChange={e => update(i, { description: e.target.value })} /></td>
                <td><input type="number" min={1} value={l.qty} onChange={e => update(i, { qty: +e.target.value })} /></td>
                <td><input type="number" min={0} value={l.rate} onChange={e => update(i, { rate: +e.target.value })} /></td>
                <td className="amt">{money(l.qty * l.rate)}</td>
                <td><button type="button" className="modal-x" aria-label="Remove line" onClick={() => setLines(ls => ls.filter((_, j) => j !== i))}>×</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="button" className="link add-line" onClick={() => setLines(ls => [...ls, { description: '', qty: 1, rate: 0 }])}>+ Add line</button>

        <div className="modal-total"><span className="muted">Total</span><strong>{money(total)}</strong></div>

        {status === 'error' && (
          <div className="form-error" role="alert" data-testid="save-error">Couldn't save invoice: {error}. Try again.</div>
        )}

        <div className="modal-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" testId="save-invoice" disabled={status === 'saving'}>
            {status === 'saving' ? 'Saving…' : 'Save invoice'}
          </Button>
        </div>
      </form>
    </div>
  );
}
