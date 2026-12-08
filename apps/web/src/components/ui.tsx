import * as DialogPrimitive from '@radix-ui/react-dialog';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { AlertTriangle, Flame, Snowflake, SunMedium, X } from 'lucide-react';
import { createContext, forwardRef, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { TEMPERATURE_LABELS } from '@pg/shared';
import type { Temperature } from '@/lib/types';
import { cn } from '@/lib/utils';

// ─── Button ────────────────────────────────────────────────────────────────────
type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
};
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant = 'secondary', size = 'md', ...p }, ref) => (
  <button
    ref={ref}
    className={cn(
      'inline-flex items-center justify-center gap-1.5 rounded-md font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
      size === 'sm' ? 'h-7 px-2.5 text-xs' : 'h-8 px-3 text-[13px]',
      variant === 'primary' && 'bg-brand text-brand-fg hover:brightness-110',
      variant === 'secondary' && 'border border-border bg-panel hover:bg-panel-2',
      variant === 'ghost' && 'text-muted hover:bg-panel-2 hover:text-text',
      variant === 'danger' && 'bg-danger text-white hover:brightness-110',
      className,
    )}
    {...p}
  />
));
Button.displayName = 'Button';

export const Input = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(({ className, ...p }, ref) => (
  <input
    ref={ref}
    className={cn('h-8 w-full rounded-md border border-border bg-panel px-2.5 text-[13px] placeholder:text-muted focus:border-brand focus:outline-none', className)}
    {...p}
  />
));
Input.displayName = 'Input';

export const Select = ({ className, ...p }: React.SelectHTMLAttributes<HTMLSelectElement>) => (
  <select className={cn('h-8 rounded-md border border-border bg-panel px-2 text-[13px] focus:border-brand focus:outline-none', className)} {...p} />
);

let fieldSeq = 0;
/**
 * Field label. Accessibility: links itself to the form control that follows it (same wrapper), so screen readers
 * announce the field and clicking the label focuses it — without threading ids through every form.
 */
export const Label = ({ children, className, htmlFor }: { children: ReactNode; className?: string; htmlFor?: string }) => {
  const ref = useRef<HTMLLabelElement>(null);
  useLayoutEffect(() => {
    const l = ref.current;
    if (!l || htmlFor) return;
    let el: Element | null = l.nextElementSibling;
    while (el && !el.matches('input, select, textarea') && !el.querySelector('input, select, textarea')) el = el.nextElementSibling;
    const control = el ? (el.matches('input, select, textarea') ? el : el.querySelector('input, select, textarea')) : null;
    if (!control) return;
    if (!control.id) control.id = `field-${++fieldSeq}`;
    l.htmlFor = control.id;
  });
  return (
    <label ref={ref} htmlFor={htmlFor} className={cn('mb-1 block text-xs font-medium text-muted', className)}>
      {children}
    </label>
  );
};

// ─── Surfaces ──────────────────────────────────────────────────────────────────
export const Card = ({ className, children, title, action }: { className?: string; children: ReactNode; title?: ReactNode; action?: ReactNode }) => (
  <section className={cn('rounded-lg border border-border bg-panel', className)}>
    {title && (
      <header className="flex items-center justify-between border-b border-border px-4 py-2.5">
        <h2 className="text-[13px] font-semibold">{title}</h2>
        {action}
      </header>
    )}
    {children}
  </section>
);

export const PageHeader = ({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) => (
  <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
    <div>
      <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
      {subtitle && <p className="mt-0.5 text-[13px] text-muted">{subtitle}</p>}
    </div>
    {actions && <div className="flex items-center gap-2">{actions}</div>}
  </div>
);

export const Skeleton = ({ className }: { className?: string }) => <div className={cn('skeleton h-4', className)} />;

export const EmptyState = ({ title, children, icon }: { title: string; children?: ReactNode; icon?: ReactNode }) => (
  <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
    <div className="text-muted">{icon ?? <AlertTriangle size={20} />}</div>
    <p className="font-medium">{title}</p>
    {children && <div className="max-w-md text-[13px] text-muted">{children}</div>}
  </div>
);

export const ErrorState = ({ error }: { error: unknown }) => (
  <EmptyState title="Impossible de charger les données">{error instanceof Error ? error.message : 'Erreur inconnue'}</EmptyState>
);

// ─── Badges ────────────────────────────────────────────────────────────────────
export const Badge = ({ children, className, tone = 'neutral' }: { children: ReactNode; className?: string; tone?: 'neutral' | 'brand' | 'hot' | 'warm' | 'cold' | 'danger' }) => (
  <span
    className={cn(
      'inline-flex h-5 items-center gap-1 whitespace-nowrap rounded px-1.5 text-[11px] font-medium',
      tone === 'neutral' && 'bg-panel-2 text-muted',
      tone === 'brand' && 'bg-brand-soft text-brand',
      tone === 'hot' && 'bg-hot-soft text-hot',
      tone === 'warm' && 'bg-warm-soft text-warm',
      tone === 'cold' && 'bg-cold-soft text-cold',
      tone === 'danger' && 'bg-hot-soft text-danger',
      className,
    )}
  >
    {children}
  </span>
);

const TEMP_ICON = { hot: Flame, warm: SunMedium, cold: Snowflake } as const;
export const TemperatureBadge = ({ value }: { value: Temperature | null | undefined }) => {
  if (!value) return <Badge>—</Badge>;
  const Icon = TEMP_ICON[value];
  return (
    <Badge tone={value}>
      <Icon size={11} />
      {TEMPERATURE_LABELS[value]}
    </Badge>
  );
};

export const EMAIL_STATUS: Record<string, { label: string; tone: 'brand' | 'warm' | 'danger' | 'neutral' }> = {
  valid: { label: 'valide', tone: 'brand' },
  risky: { label: 'risqué', tone: 'warm' },
  invalid: { label: 'invalide', tone: 'danger' },
  unknown: { label: 'inconnu', tone: 'neutral' },
};

/** Small horizontal meter 0-100. */
export const Meter = ({ value, color = 'var(--brand)' }: { value: number | null; color?: string }) => (
  <div className="flex items-center gap-2">
    <span className="tabular w-6 text-right">{value ?? '—'}</span>
    <div className="h-1.5 w-14 overflow-hidden rounded-full bg-panel-2">
      <div className="h-full rounded-full" style={{ width: `${Math.max(0, Math.min(100, value ?? 0))}%`, background: color }} />
    </div>
  </div>
);

// ─── Tooltip ───────────────────────────────────────────────────────────────────
export const Tooltip = ({ content, children }: { content: ReactNode; children: ReactNode }) => (
  <TooltipPrimitive.Root delayDuration={200}>
    <TooltipPrimitive.Trigger asChild>
      <span className="inline-flex" tabIndex={0}>
        {children}
      </span>
    </TooltipPrimitive.Trigger>
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content sideOffset={6} className="z-50 max-w-xs rounded-md border border-border bg-panel px-2.5 py-1.5 text-xs shadow-lg">
        {content}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  </TooltipPrimitive.Root>
);
export const TooltipProvider = TooltipPrimitive.Provider;

// ─── Dialog ────────────────────────────────────────────────────────────────────
export function Dialog({ open, onOpenChange, title, description, children, footer }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/40" />
        {/* Header and footer stay put; a long body scrolls, so the actions are always reachable on a short screen. */}
        <DialogPrimitive.Content className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-32px)] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-border bg-panel p-5 shadow-2xl">
          <div className="mb-3 flex shrink-0 items-start justify-between gap-4">
            <div>
              <DialogPrimitive.Title className="text-[15px] font-semibold">{title}</DialogPrimitive.Title>
              {description && <DialogPrimitive.Description className="mt-1 text-[13px] text-muted">{description}</DialogPrimitive.Description>}
            </div>
            <DialogPrimitive.Close className="text-muted hover:text-text" aria-label="Fermer">
              <X size={16} />
            </DialogPrimitive.Close>
          </div>
          <div className="-mx-1 min-h-0 overflow-y-auto px-1">{children}</div>
          {footer && <div className="mt-5 flex shrink-0 justify-end gap-2">{footer}</div>}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

// ─── Toasts ────────────────────────────────────────────────────────────────────
type Toast = { id: number; message: string; tone: 'success' | 'error' };
const ToastCtx = createContext<(message: string, tone?: Toast['tone']) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((message: string, tone: Toast['tone'] = 'success') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, message, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="fixed right-4 bottom-4 z-[60] flex flex-col gap-2" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={cn('rounded-md border px-3.5 py-2.5 text-[13px] shadow-lg', t.tone === 'success' ? 'border-border bg-panel' : 'border-danger/40 bg-hot-soft text-danger')}
          >
            {t.message}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ─── Pagination ────────────────────────────────────────────────────────────────
export const Pagination = ({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) => {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex items-center justify-between border-t border-border px-4 py-2 text-xs text-muted">
      <span className="tabular">
        {total === 0 ? '0 résultat' : `${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} sur ${total.toLocaleString('fr-FR')}`}
      </span>
      <div className="flex items-center gap-1">
        <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Précédent
        </Button>
        <span className="tabular px-1">
          {page} / {pages}
        </span>
        <Button size="sm" variant="ghost" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          Suivant
        </Button>
      </div>
    </div>
  );
};
