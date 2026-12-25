import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Button as GlisseButton } from 'glisse';

export type AppButtonVariant = 'primary' | 'glass' | 'quiet' | 'danger';

export interface AppButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> {
  variant?: AppButtonVariant;
  size?: 'sm' | 'md' | 'lg';
  icon?: ReactNode;
  loading?: boolean;
  tone?: 'danger';
  type?: 'button' | 'submit' | 'reset';
}

/**
 * One button vocabulary for the whole app.
 * - primary / glass / danger are Glisse buttons (lens, press stretch, morphing width).
 * - quiet is a flat pill for dense toolbar groups and row-level actions.
 */
export function AppButton({
  variant = 'glass',
  size = 'md',
  icon,
  loading = false,
  tone,
  type = 'button',
  className,
  children,
  ...rest
}: AppButtonProps) {
  if (variant === 'quiet') {
    const classes = ['btn-quiet', className].filter(Boolean).join(' ');
    return (
      <button
        type={type}
        className={classes}
        data-size={size}
        data-tone={tone}
        {...rest}
      >
        {icon ? <span className="btn-quiet-icon">{icon}</span> : null}
        {children ? <span className="btn-quiet-label">{children}</span> : null}
      </button>
    );
  }

  const classes = ['ldm-btn', className].filter(Boolean).join(' ');
  return (
    <GlisseButton
      type={type}
      variant={variant === 'primary' ? 'filled' : 'glass'}
      destructive={variant === 'danger'}
      size={size}
      icon={icon}
      loading={loading}
      className={classes}
      {...rest}
    >
      {children}
    </GlisseButton>
  );
}