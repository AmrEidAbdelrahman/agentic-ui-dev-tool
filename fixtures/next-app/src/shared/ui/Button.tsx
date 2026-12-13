import type { ComponentProps } from 'react';
export function Button({ children, ...props }: ComponentProps<'button'>) {
  return (
    <button className="btn" {...props}>
      {children}
    </button>
  );
}
