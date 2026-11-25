import { describe, expect, it } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { PLAYBOOKS, listDefinitionSchema, rootConditionSchema, describeCondition, type ConditionNode } from '@pg/shared';
import { compileCondition, compileListWhere } from '../src/dsl-compiler.js';

const dialect = new PgDialect();
const toSql = (n: ConditionNode) => dialect.sqlToQuery(compileCondition(n));
const rule = (field: string, operator: string, value?: unknown): ConditionNode =>
  ({ kind: 'rule', id: 'r', field, operator, value }) as ConditionNode;

describe('condition DSL', () => {
  it('binds every user value as a parameter (no interpolation)', () => {
    const evil = "x'); drop table users; --";
    const q = toSql({ kind: 'group', id: 'g', op: 'and', children: [rule('city', 'contains', evil), rule('department', 'in', [evil])] });
    expect(q.sql).not.toContain('drop table');
    expect(q.params.join('|')).toContain('drop table');
  });

  it('compiles numbers, ranges, enums and booleans', () => {
    expect(toSql(rule('total', 'gte', 60)).params).toEqual([60]);
    expect(toSql(rule('fiscal_days', 'between', [90, 30])).sql).toContain('days_until_mmdd');
    expect(toSql(rule('temperature', 'in', ['hot', 'warm'])).params).toEqual(['hot', 'warm']);
    expect(toSql(rule('has_valid_email', 'is_true')).sql).toContain("'valid'");
    expect(toSql(rule('signal', 'within_days', { type: 'pharmacy_opening', days: 90 })).params).toEqual(['pharmacy_opening', 90]);
    expect(toSql(rule('signal', 'not_within_days', { type: 'contact_fatigue', days: 30 })).sql).toMatch(/^not /);
  });

  it('nests groups with AND / OR and treats an empty group as true', () => {
    const q = toSql({ kind: 'group', id: 'a', op: 'or', children: [rule('fit', 'gt', 40), { kind: 'group', id: 'b', op: 'and', children: [] }] });
    expect(q.sql).toContain(' or ');
    expect(q.sql).toContain('true');
  });

  it('rejects unknown fields, wrong operators and bad values', () => {
    expect(rootConditionSchema.safeParse(rule('password_hash', 'eq', 'x')).success).toBe(false);
    expect(rootConditionSchema.safeParse(rule('temperature', 'gt', 3)).success).toBe(false);
    expect(rootConditionSchema.safeParse(rule('total', 'gte', 'abc')).success).toBe(false);
    expect(rootConditionSchema.safeParse(rule('department', 'in', [])).success).toBe(false);
  });

  it('limits depth (DoS protection)', () => {
    let n: ConditionNode = rule('fit', 'gt', 1);
    for (let i = 0; i < 6; i++) n = { kind: 'group', id: `g${i}`, op: 'and', children: [n] };
    expect(rootConditionSchema.safeParse(n).success).toBe(false);
  });

  it('validates and compiles every playbook', () => {
    for (const p of PLAYBOOKS) {
      const parsed = listDefinitionSchema.parse(p.definition);
      expect(() => dialect.sqlToQuery(compileListWhere(parsed))).not.toThrow();
      expect(describeCondition(parsed.condition).length).toBeGreaterThan(3);
    }
  });
});
