import { createRoot } from 'react-dom/client';
import { OrdersPage } from './shared/features/orders/OrdersPage';
function App() {
  return <OrdersPage />;
}
createRoot(document.getElementById('root')!).render(<App />);
