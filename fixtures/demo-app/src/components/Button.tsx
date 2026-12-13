import type { ReactNode } from 'react';

export function Button({ children, variant = 'secondary', size, testId, onClick, type = 'button', disabled }: {
  children: ReactNode; variant?: 'primary' | 'secondary'; size?: 'lg'; testId?: string;
  onClick?: () => void; type?: 'button' | 'submit'; disabled?: boolean;
}) {
  return <button type={type} className={`btn ${variant}${size ? ` ${size}` : ''}`} data-testid={testId} onClick={onClick} disabled={disabled}>{children}</button>;
}
