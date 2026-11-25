import * as DialogPrimitive from '@radix-ui/react-dialog';
import * as DropdownPrimitive from '@radix-ui/react-dropdown-menu';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Button, Dialog } from './ui';

// ─── Dropdown menu ─────────────────────────────────────────────────────────────
export const Menu = DropdownPrimitive.Root;
export const MenuTrigger = DropdownPrimitive.Trigger;
export function MenuContent({ children, align = 'end', className }: { children: ReactNode; align?: 'start' | 'end' | 'center'; className?: string }) {
  return (
    <DropdownPrimitive.Portal>
      <DropdownPrimitive.Content align={align} sideOffset={6} className={cn('z-50 min-w-48 rounded-lg border border-border bg-panel p-1 shadow-xl', className)}>
        {children}
      </DropdownPrimitive.Content>
    </DropdownPrimitive.Portal>
  );
}
export function MenuItem({ children, onSelect, danger, disabled, shortcut }: { children: ReactNode; onSelect?: () => void; danger?: boolean; disabled?: boolean; shortcut?: string }) {
  return (
    <DropdownPrimitive.Item
      disabled={disabled}
      onSelect={onSelect}
      className={cn(
        'flex cursor-pointer select-none items-center gap-2 rounded-md px-2 py-1.5 text-[13px] outline-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 data-[highlighted]:bg-panel-2',
        danger && 'text-danger',
      )}
    >
      {children}
      {shortcut && <kbd className="ml-auto text-[10px] text-muted">{shortcut}</kbd>}
    </DropdownPrimitive.Item>
  );
}
export const MenuLabel = ({ children }: { children: ReactNode }) => <DropdownPrimitive.Label className="px-2 py-1 text-[11px] font-medium uppercase tracking-wide text-muted">{children}</DropdownPrimitive.Label>;
export const MenuSeparator = () => <DropdownPrimitive.Separator className="my-1 h-px bg-border" />;
export function MenuCheckbox({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <DropdownPrimitive.CheckboxItem
      checked={checked}
      onCheckedChange={(v) => onChange(v === true)}
      onSelect={(e) => e.preventDefault()}
      className="flex cursor-pointer select-none items-center gap-2 rounded-md px-2 py-1.5 text-[13px] outline-none data-[highlighted]:bg-panel-2"
    >
      <span className={cn('grid size-4 place-items-center rounded border', checked ? 'border-brand bg-brand text-brand-fg' : 'border-border')}>{checked && <Check size={11} />}</span>
      {children}
    </DropdownPrimitive.CheckboxItem>
  );
}

// ─── Popover ───────────────────────────────────────────────────────────────────
export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;
export function PopoverContent({ children, className, align = 'start' }: { children: ReactNode; className?: string; align?: 'start' | 'end' | 'center' }) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content align={align} sideOffset={6} className={cn('z-50 rounded-lg border border-border bg-panel p-2 shadow-xl', className)}>
        {children}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  );
}

// ─── Multi-select with search ──────────────────────────────────────────────────
export function MultiSelect({ options, value, onChange, placeholder = 'Choisir…', className }: {
  options: ReadonlyArray<{ value: string; label: string }>;
  value: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
  className?: string;
}) {
  const [q, setQ] = useState('');
  const labels = useMemo(() => new Map(options.map((o) => [o.value, o.label])), [options]);
  const filtered = options.filter((o) => o.label.toLowerCase().includes(q.toLowerCase()));
  const toggle = (v: string) => onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button className={cn('flex h-8 min-w-40 max-w-80 items-center gap-1 rounded-md border border-border bg-panel px-2 text-left text-[13px]', className)}>
          <span className={cn('flex-1 truncate', value.length === 0 && 'text-muted')}>
            {value.length === 0 ? placeholder : value.length <= 2 ? value.map((v) => labels.get(v) ?? v).join(', ') : `${value.length} sélectionnés`}
          </span>
          <ChevronDown size={13} className="text-muted" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-0">
        <div className="flex items-center gap-1.5 border-b border-border px-2">
          <Search size={13} className="text-muted" />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rechercher…" className="h-9 w-full bg-transparent text-[13px] outline-none" />
        </div>
        <ul className="max-h-64 overflow-y-auto p-1" role="listbox" aria-multiselectable>
          {filtered.map((o) => {
            const on = value.includes(o.value);
            return (
              <li key={o.value}>
                <button role="option" aria-selected={on} onClick={() => toggle(o.value)} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-panel-2">
                  <span className={cn('grid size-4 shrink-0 place-items-center rounded border', on ? 'border-brand bg-brand text-brand-fg' : 'border-border')}>{on && <Check size={11} />}</span>
                  <span className="truncate">{o.label}</span>
                </button>
              </li>
            );
          })}
          {filtered.length === 0 && <li className="px-2 py-3 text-center text-xs text-muted">Aucun résultat</li>}
        </ul>
        {value.length > 0 && (
          <div className="border-t border-border p-1.5 text-right">
            <button onClick={() => onChange([])} className="text-xs text-muted hover:text-text">Tout effacer</button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

// ─── Side sheet (drawer) ───────────────────────────────────────────────────────
export function Sheet({ open, onOpenChange, title, description, children, footer, side = 'right', width = 520 }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  side?: 'left' | 'right';
  width?: number;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/30" />
        <DialogPrimitive.Content
          className={cn('fixed top-0 z-50 flex h-full max-w-[100vw] flex-col border-border bg-panel shadow-2xl', side === 'right' ? 'right-0 border-l' : 'left-0 border-r')}
          style={{ width }}
        >
          <header className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
            <div className="min-w-0">
              <DialogPrimitive.Title className="truncate text-[15px] font-semibold">{title}</DialogPrimitive.Title>
              {description && <DialogPrimitive.Description className="mt-0.5 text-[13px] text-muted">{description}</DialogPrimitive.Description>}
            </div>
            <DialogPrimitive.Close className="text-muted hover:text-text" aria-label="Fermer">
              <X size={16} />
            </DialogPrimitive.Close>
          </header>
          <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
          {footer && <footer className="flex justify-end gap-2 border-t border-border px-5 py-3">{footer}</footer>}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

// ─── Tabs ──────────────────────────────────────────────────────────────────────
export function Tabs<T extends string>({ value, onChange, tabs, className }: { value: T; onChange: (v: T) => void; tabs: ReadonlyArray<{ value: T; label: ReactNode; count?: number }>; className?: string }) {
  return (
    <div role="tablist" className={cn('flex gap-1 border-b border-border', className)}>
      {tabs.map((t) => (
        <button
          key={t.value}
          role="tab"
          aria-selected={value === t.value}
          onClick={() => onChange(t.value)}
          className={cn('-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-[13px]', value === t.value ? 'border-brand font-medium text-text' : 'border-transparent text-muted hover:text-text')}
        >
          {t.label}
          {t.count !== undefined && <span className="tabular rounded bg-panel-2 px-1.5 text-[11px] text-muted">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

// ─── Switch ────────────────────────────────────────────────────────────────────
export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn('relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50', checked ? 'bg-brand' : 'bg-border')}
    >
      <span className={cn('absolute top-0.5 size-4 rounded-full bg-white shadow transition-transform', checked ? 'translate-x-4' : 'translate-x-0.5')} />
    </button>
  );
}

// ─── Confirm dialog (promise-based) ────────────────────────────────────────────

type ConfirmOptions = { title: string; description?: ReactNode; confirmLabel?: string; danger?: boolean };
const ConfirmCtx = createContext<(o: ConfirmOptions) => Promise<boolean>>(async () => false);
export const useConfirm = () => useContext(ConfirmCtx);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<(v: boolean) => void>(() => {});
  const confirm = useCallback((o: ConfirmOptions) => {
    setOpts(o);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);
  const close = (v: boolean) => {
    resolver.current(v);
    setOpts(null);
  };
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      <Dialog
        open={!!opts}
        onOpenChange={(o) => !o && close(false)}
        title={opts?.title ?? ''}
        description={opts?.description}
        footer={
          <>
            <Button variant="ghost" onClick={() => close(false)}>Annuler</Button>
            <Button variant={opts?.danger ? 'danger' : 'primary'} onClick={() => close(true)} autoFocus>
              {opts?.confirmLabel ?? 'Confirmer'}
            </Button>
          </>
        }
      />
    </ConfirmCtx.Provider>
  );
}
