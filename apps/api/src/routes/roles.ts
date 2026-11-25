import type { Role } from '@pg/shared';

export const ALL: readonly Role[] = ['admin', 'growth', 'reader'];
export const EDITORS: readonly Role[] = ['admin', 'growth'];
export const ADMINS: readonly Role[] = ['admin'];
