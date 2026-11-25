export const ROLES = ['admin', 'growth', 'reader'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  growth: 'Growth',
  reader: 'Lecture',
};

export const TEMPERATURE_LABELS = { hot: 'Chaud', warm: 'Tiède', cold: 'Froid' } as const;
