import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Mock API: the revenue endpoint always fails, so the demo has a failed request to show.
const mockApi = {
  name: 'mock-api',
  configureServer(server: any) {
    server.middlewares.use('/api/revenue', (_req: any, res: any) => {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'revenue_service_unavailable', message: 'Upstream ledger timed out' }));
    });
    // Demo bug: saving an invoice always fails with a gateway error.
    server.middlewares.use('/api/invoices', (req: any, res: any, next: any) => {
      if (req.method !== 'POST') return next();
      setTimeout(() => {
        res.statusCode = 502;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'bad_gateway', message: 'invoice-service did not respond (upstream reset)' }));
      }, 900);
    });
  },
};

export default defineConfig({ plugins: [react(), mockApi] });
