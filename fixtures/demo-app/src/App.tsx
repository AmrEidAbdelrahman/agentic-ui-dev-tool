import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { Overview } from './pages/Overview';
import { Customers } from './pages/Customers';

export function App() {
  const page = location.pathname.startsWith('/customers') ? 'customers' : 'overview';
  return (
    <div className="shell">
      <Sidebar active={page} />
      <main className="main">
        <Header title={page === 'customers' ? 'Customers' : 'Welcome back Jules 👋'} />
        {page === 'customers' ? <Customers /> : <Overview />}
      </main>
    </div>
  );
}
