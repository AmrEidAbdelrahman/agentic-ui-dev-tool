import { forwardRef, memo, type ReactNode } from 'react';
export const Badge = memo(function Badge({ label }: { label: string }) {
  return <span data-testid="badge">{label}</span>;
});
export const Card = forwardRef<HTMLDivElement, { children: ReactNode }>(function Card({ children }, ref) {
  return <div ref={ref} data-testid="card">{children}</div>;
});
