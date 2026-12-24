import type { ButtonHTMLAttributes } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'border border-indigo-500/30 bg-indigo-600 text-white shadow-[0_1px_2px_rgba(15,23,42,0.08),0_8px_20px_-10px_rgba(79,70,229,0.65)] hover:bg-indigo-700 hover:shadow-[0_2px_4px_rgba(15,23,42,0.08),0_12px_24px_-10px_rgba(79,70,229,0.7)] disabled:border-transparent disabled:bg-indigo-300 disabled:shadow-none dark:hover:bg-[#4338ca]',
  secondary:
    'border border-slate-300 bg-[var(--surface)] text-slate-700 shadow-sm hover:border-slate-400/70 hover:bg-slate-50 hover:text-slate-900 disabled:border-slate-200 disabled:bg-slate-50 disabled:text-slate-400 disabled:shadow-none',
  ghost:
    'border border-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:text-slate-400 disabled:hover:bg-transparent',
  danger:
    'border border-red-600/30 bg-red-600 text-white shadow-[0_1px_2px_rgba(15,23,42,0.08),0_8px_20px_-10px_rgba(220,38,38,0.55)] hover:bg-red-700 hover:shadow-[0_2px_4px_rgba(15,23,42,0.08),0_12px_24px_-10px_rgba(220,38,38,0.6)] disabled:border-transparent disabled:bg-red-300 disabled:shadow-none dark:hover:bg-[#b91c1c]',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'min-h-8 px-3 py-1.5 text-[13px]',
  md: 'min-h-10 px-4 py-2 text-sm',
};

/** Shared visual style for buttons and links that look like buttons. */
export function buttonStyles({
  variant = 'primary',
  size = 'md',
  className = '',
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
} = {}): string {
  return `inline-flex shrink-0 select-none items-center justify-center gap-2 whitespace-nowrap rounded-xl font-semibold tracking-[-0.005em] transition-[background-color,border-color,color,box-shadow,transform] duration-150 active:translate-y-px focus-visible:ring-2 focus-visible:ring-indigo-500/40 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`;
}

export function Button({
  variant = 'primary',
  size = 'md',
  className = '',
  type = 'button',
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`${buttonStyles({ variant, size, className })} disabled:cursor-not-allowed disabled:active:translate-y-0`}
      {...props}
    />
  );
}
