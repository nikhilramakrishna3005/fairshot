import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { LoaderCircle } from 'lucide-react';
import { Link, type LinkProps } from 'react-router';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'onDark' | 'onDarkSecondary' | 'offer';
type Size = 'sm' | 'md' | 'lg';

const base =
  'inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-[background-color,box-shadow,color,transform] duration-150 select-none active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45';

const variants: Record<Variant, string> = {
  primary: 'bg-teal-500 text-white hover:bg-teal-400 shadow-glow',
  secondary: 'bg-ink-850 text-mist-50 border border-ink-700 hover:bg-ink-800',
  ghost: 'text-mist-200 hover:bg-ink-800 hover:text-mist-50',
  danger: 'bg-ink-850 text-danger-400 border border-danger-400/25 hover:bg-danger-400/10',
  // For the dark waiting-room stage.
  onDark: 'bg-teal-300 text-[#0F1720] hover:bg-white focus-visible:outline-white',
  onDarkSecondary: 'bg-white/10 text-white ring-1 ring-white/20 hover:bg-white/15 focus-visible:outline-white',
  offer: 'bg-amber-300 text-[#0F1720] hover:bg-white focus-visible:outline-white',
};

const sizes: Record<Size, string> = {
  sm: 'h-9 px-3 text-sm',
  md: 'h-11 px-4 text-sm',
  lg: 'h-13 px-6 text-base',
};

export function buttonClass(variant: Variant = 'primary', size: Size = 'md', extra = ''): string {
  return `${base} ${variants[variant]} ${sizes[size]} ${extra}`;
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement>;
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: ReactNode;
}

export function Button({ variant, size, loading, icon, className = '', children, disabled, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      className={buttonClass(variant, size, className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

export function ButtonLink({
  variant,
  size,
  className = '',
  ...rest
}: LinkProps & { variant?: Variant; size?: Size }) {
  return <Link className={buttonClass(variant, size, className)} {...rest} />;
}
