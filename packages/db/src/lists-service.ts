import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { ListDefinition } from '@pg/shared';
import type { Db } from './index.js';
import { compileListWhere, LIST_SORTS } from './dsl-compiler.js';
import { contacts, listMemberships, lists, organizations, scores } from './schema.js';

export const listRowSelect = {
  id: organizations.id,
  name: organizations.name,
  city: organizations.city,
  department: organizations.department,
  groupement: organizations.groupement,
  fit: scores.fit,
  intent: scores.intent,
  total: scores.total,
  temperature: scores.temperature,
  topSignalKey: scores.topSignalKey,
  topSignalAt: scores.topSignalAt,
};

/** Count + sample of the accounts matching a list definition (nothing is written). */
export async function previewList(db: Db, def: ListDefinition, sampleSize = 25) {
  const where = compileListWhere(def);
  const [rows, [count]] = await Promise.all([
    db
      .select(listRowSelect)
      .from(organizations)
      .leftJoin(scores, eq(scores.organizationId, organizations.id))
      .where(where)
      .orderBy(LIST_SORTS[def.sort], organizations.name)
      .limit(Math.min(sampleSize, def.limit ?? sampleSize)),
    db.select({ n: sql<number>`count(*)::int` }).from(organizations).leftJoin(scores, eq(scores.organizationId, organizations.id)).where(where),
  ]);
  const total = count?.n ?? 0;
  return { count: def.limit ? Math.min(def.limit, total) : total, sample: rows };
}

/** Best reachable decision maker per organization (valid email first). */
export async function targetContacts(db: Db, orgIds: string[]) {
  if (orgIds.length === 0) return new Map<string, typeof contacts.$inferSelect>();
  const rows = await db
    .select()
    .from(contacts)
    .where(and(inArray(contacts.organizationId, orgIds), eq(contacts.isDecisionMaker, true), eq(contacts.optOut, false), isNull(contacts.deletedAt)));
  const rank = (s: string) => ({ valid: 0, risky: 1, unknown: 2, invalid: 3 })[s] ?? 4;
  const best = new Map<string, typeof contacts.$inferSelect>();
  for (const c of rows.sort((a, b) => rank(a.emailStatus) - rank(b.emailStatus))) if (!best.has(c.organizationId)) best.set(c.organizationId, c);
  return best;
}

/** Re-evaluates a list and records entries/exits in list_memberships (history is kept). */
export async function refreshList(db: Db, listId: string): Promise<{ entered: number; exited: number; total: number }> {
  const [list] = await db.select().from(lists).where(eq(lists.id, listId));
  if (!list) throw new Error('List not found');
  const def = list.definition as ListDefinition;
  let q = db
    .select({ id: organizations.id })
    .from(organizations)
    .leftJoin(scores, eq(scores.organizationId, organizations.id))
    .where(compileListWhere(def))
    .orderBy(LIST_SORTS[def.sort])
    .$dynamic();
  if (def.limit) q = q.limit(def.limit);
  const matching = new Set((await q).map((r) => r.id));

  const current = await db
    .select({ id: listMemberships.id, organizationId: listMemberships.organizationId })
    .from(listMemberships)
    .where(and(eq(listMemberships.listId, listId), isNull(listMemberships.exitedAt)));
  const currentOrgs = new Set(current.map((c) => c.organizationId));

  const toEnter = [...matching].filter((id) => !currentOrgs.has(id));
  const toExit = current.filter((c) => !matching.has(c.organizationId)).map((c) => c.id);
  const targets = await targetContacts(db, toEnter);

  await db.transaction(async (tx) => {
    if (toExit.length) await tx.update(listMemberships).set({ exitedAt: new Date() }).where(inArray(listMemberships.id, toExit));
    for (let i = 0; i < toEnter.length; i += 500) {
      await tx.insert(listMemberships).values(
        toEnter.slice(i, i + 500).map((organizationId) => ({ listId, organizationId, contactId: targets.get(organizationId)?.id ?? null })),
      );
    }
    await tx.update(lists).set({ updatedAt: new Date() }).where(eq(lists.id, listId));
  });
  return { entered: toEnter.length, exited: toExit.length, total: matching.size };
}

export async function listMembers(db: Db, listId: string, page: number, pageSize: number) {
  const where = and(eq(listMemberships.listId, listId), isNull(listMemberships.exitedAt));
  const [rows, [count]] = await Promise.all([
    db
      .select({ ...listRowSelect, enteredAt: listMemberships.enteredAt, contactName: sql<string | null>`${contacts.firstName} || ' ' || ${contacts.lastName}`, emailStatus: contacts.emailStatus })
      .from(listMemberships)
      .innerJoin(organizations, eq(organizations.id, listMemberships.organizationId))
      .leftJoin(scores, eq(scores.organizationId, organizations.id))
      .leftJoin(contacts, eq(contacts.id, listMemberships.contactId))
      .where(where)
      .orderBy(desc(scores.total))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ n: sql<number>`count(*)::int` }).from(listMemberships).where(where),
  ]);
  return { total: count?.n ?? 0, page, pageSize, rows };
}
