import { ClientFilterPanel } from './ClientFilterPanel';
function OrdersHeader() {
  return <h1 data-testid="server-title">Orders (server)</h1>;
}
export default function OrdersRoute() {
  return (
    <main>
      <OrdersHeader />
      <ClientFilterPanel />
    </main>
  );
}
