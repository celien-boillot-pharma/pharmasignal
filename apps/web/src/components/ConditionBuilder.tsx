import { useQuery } from '@tanstack/react-query';
import { FolderPlus, Plus, Trash2 } from 'lucide-react';
import { newId, OPERATORS, type ConditionNode, type FieldDef, type GroupNode, type Operator, type RuleNode } from '@pg/shared';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { MultiSelect } from './primitives';
import { Button, Input, Select } from './ui';

export type FieldWithOptions = FieldDef & { options: Array<{ value: string; label: string }> };

export const useConditionFields = () =>
  useQuery({ queryKey: ['list-fields'], queryFn: () => api<FieldWithOptions[]>('/api/lists/fields'), staleTime: 5 * 60_000 });

function defaultRule(field: FieldWithOptions): RuleNode {
  const operator = field.operators[0] as Operator;
  const value =
    field.type === 'signal' ? { type: field.options[0]?.value ?? '', days: 30 }
    // A new condition is valid right away (first option preselected), so the live preview shows up at once.
    : field.type === 'enum' ? (field.options[0] ? [field.options[0].value] : [])
    : field.type === 'number' ? (operator === 'between' ? [0, 100] : 50)
    : field.type === 'text' ? ''
    : undefined;
  return { kind: 'rule', id: newId(), field: field.key, operator, value: value as RuleNode['value'] };
}

function valueForOperator(field: FieldWithOptions, op: Operator, prev: RuleNode['value']): RuleNode['value'] {
  if (op === 'between') return Array.isArray(prev) && typeof prev[0] === 'number' ? prev : [0, 100];
  if (['gt', 'gte', 'lt', 'lte', 'eq', 'neq'].includes(op) && field.type === 'number') return typeof prev === 'number' ? prev : 50;
  if (['exists', 'not_exists', 'is_true', 'is_false'].includes(op)) return undefined;
  if (['in', 'not_in'].includes(op)) return Array.isArray(prev) && prev.length && typeof prev[0] !== 'number' ? prev : field.options[0] ? [field.options[0].value] : [];
  return prev;
}

function RuleEditor({ rule, fields, onChange, onRemove, disabled }: { rule: RuleNode; fields: FieldWithOptions[]; onChange: (r: RuleNode) => void; onRemove: () => void; disabled?: boolean }) {
  const field = fields.find((f) => f.key === rule.field);
  const groups = [...new Set(fields.map((f) => f.group))];
  if (!field) return null;
  const v = rule.value;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-panel px-2 py-1.5">
      <Select
        disabled={disabled}
        value={rule.field}
        onChange={(e) => {
          const f = fields.find((x) => x.key === e.target.value);
          if (f) onChange({ ...defaultRule(f), id: rule.id });
        }}
        aria-label="Champ"
        className="max-w-56"
      >
        {groups.map((g) => (
          <optgroup key={g} label={g}>
            {fields.filter((f) => f.group === g).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
          </optgroup>
        ))}
      </Select>

      {field.type === 'boolean' ? (
        <Select disabled={disabled} value={rule.operator} onChange={(e) => onChange({ ...rule, operator: e.target.value as Operator })} aria-label="Valeur">
          <option value="is_true">oui</option>
          <option value="is_false">non</option>
        </Select>
      ) : (
        <Select
          disabled={disabled}
          value={rule.operator}
          onChange={(e) => {
            const op = e.target.value as Operator;
            onChange({ ...rule, operator: op, value: valueForOperator(field, op, v) });
          }}
          aria-label="Opérateur"
        >
          {field.operators.map((op) => <option key={op} value={op}>{OPERATORS[op]}</option>)}
        </Select>
      )}

      {field.type === 'signal' && v && typeof v === 'object' && !Array.isArray(v) && (
        <>
          <Select disabled={disabled} value={v.type} onChange={(e) => onChange({ ...rule, value: { ...v, type: e.target.value } })} aria-label="Type de signal" className="max-w-64">
            {field.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
          <Input disabled={disabled} type="number" min={1} max={3650} className="w-20" value={v.days} onChange={(e) => onChange({ ...rule, value: { ...v, days: Math.max(1, Number(e.target.value) || 1) } })} aria-label="Jours" />
          <span className="text-[13px] text-muted">jours</span>
        </>
      )}

      {field.type === 'enum' && ['in', 'not_in'].includes(rule.operator) && (
        <MultiSelect options={field.options} value={Array.isArray(v) ? (v as string[]) : []} onChange={(nv) => onChange({ ...rule, value: nv })} />
      )}

      {field.type === 'number' && rule.operator === 'between' && Array.isArray(v) && (
        <>
          <Input disabled={disabled} type="number" className="w-20" value={Number(v[0])} onChange={(e) => onChange({ ...rule, value: [Number(e.target.value), Number(v[1])] })} aria-label="Minimum" />
          <span className="text-[13px] text-muted">et</span>
          <Input disabled={disabled} type="number" className="w-20" value={Number(v[1])} onChange={(e) => onChange({ ...rule, value: [Number(v[0]), Number(e.target.value)] })} aria-label="Maximum" />
        </>
      )}
      {field.type === 'number' && ['gt', 'gte', 'lt', 'lte', 'eq'].includes(rule.operator) && (
        <Input disabled={disabled} type="number" className="w-24" value={typeof v === 'number' ? v : ''} onChange={(e) => onChange({ ...rule, value: Number(e.target.value) })} aria-label="Valeur" />
      )}
      {field.unit && field.type === 'number' && !['exists', 'not_exists'].includes(rule.operator) && <span className="text-[13px] text-muted">{field.unit}</span>}
      {field.type === 'text' && (
        <Input disabled={disabled} className="w-48" value={typeof v === 'string' ? v : ''} onChange={(e) => onChange({ ...rule, value: e.target.value })} aria-label="Texte" />
      )}

      {!disabled && (
        <button onClick={onRemove} className="ml-auto grid size-7 place-items-center rounded-md text-muted hover:bg-panel-2 hover:text-danger" aria-label="Supprimer la condition">
          <Trash2 size={14} />
        </button>
      )}
    </div>
  );
}

function GroupEditor({ group, fields, onChange, onRemove, depth, disabled }: { group: GroupNode; fields: FieldWithOptions[]; onChange: (g: GroupNode) => void; onRemove?: () => void; depth: number; disabled?: boolean }) {
  const setChild = (i: number, c: ConditionNode) => onChange({ ...group, children: group.children.map((x, j) => (j === i ? c : x)) });
  const removeChild = (i: number) => onChange({ ...group, children: group.children.filter((_, j) => j !== i) });
  const first = fields[0];
  return (
    <div className={cn('space-y-2', depth > 0 && 'rounded-lg border border-dashed border-border bg-panel-2/60 p-2.5')}>
      <div className="flex items-center gap-2">
        <div className="inline-flex rounded-md border border-border bg-panel p-0.5 text-xs" role="radiogroup" aria-label="Combinaison">
          {(['and', 'or'] as const).map((op) => (
            <button
              key={op}
              disabled={disabled}
              role="radio"
              aria-checked={group.op === op}
              onClick={() => onChange({ ...group, op })}
              className={cn('rounded px-2 py-0.5 font-medium', group.op === op ? 'bg-brand text-brand-fg' : 'text-muted hover:text-text')}
            >
              {op === 'and' ? 'ET' : 'OU'}
            </button>
          ))}
        </div>
        <span className="text-xs text-muted">{group.op === 'and' ? 'toutes les conditions' : 'au moins une condition'}</span>
        {onRemove && !disabled && (
          <button onClick={onRemove} className="ml-auto text-xs text-muted hover:text-danger">
            Supprimer le groupe
          </button>
        )}
      </div>
      {group.children.map((c, i) => (
        <div key={c.id} className="relative pl-4">
          <span className="absolute top-3 left-0 text-[10px] font-semibold text-muted">{i === 0 ? '' : group.op === 'and' ? 'ET' : 'OU'}</span>
          {c.kind === 'rule' ? (
            <RuleEditor rule={c} fields={fields} onChange={(r) => setChild(i, r)} onRemove={() => removeChild(i)} disabled={disabled} />
          ) : (
            <GroupEditor group={c} fields={fields} depth={depth + 1} onChange={(g) => setChild(i, g)} onRemove={() => removeChild(i)} disabled={disabled} />
          )}
        </div>
      ))}
      {group.children.length === 0 && <p className="pl-4 text-[13px] text-muted">Aucune condition : toutes les officines.</p>}
      {!disabled && first && (
        <div className="flex gap-2 pl-4">
          <Button size="sm" variant="ghost" onClick={() => onChange({ ...group, children: [...group.children, defaultRule(first)] })}>
            <Plus size={13} /> Condition
          </Button>
          {depth < 2 && (
            <Button size="sm" variant="ghost" onClick={() => onChange({ ...group, children: [...group.children, { kind: 'group', id: newId(), op: group.op === 'and' ? 'or' : 'and', children: [defaultRule(first)] }] })}>
              <FolderPlus size={13} /> Groupe
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export function ConditionBuilder({ value, onChange, disabled }: { value: GroupNode; onChange: (g: GroupNode) => void; disabled?: boolean }) {
  const fields = useConditionFields();
  if (!fields.data) return <div className="skeleton h-24" />;
  return <GroupEditor group={value} fields={fields.data} onChange={onChange} depth={0} disabled={disabled} />;
}

/** Turns a condition into readable French, using the API field options for labels. */
export function useDescribe() {
  const fields = useConditionFields();
  return (field: string, value: string) => fields.data?.find((f) => f.key === field)?.options.find((o) => o.value === value)?.label ?? value;
}
