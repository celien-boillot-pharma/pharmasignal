import { describe, expect, it } from 'vitest';
import { PAGE_KEYS, pageForApi, pageForPath, visiblePages } from '../src/roles.js';

describe('custom roles: visible pages (ADR 0019)', () => {
  it('shows every page to an admin, whatever the role or exceptions say', () => {
    expect(visiblePages('admin', [], ['crosssell'])).toEqual(PAGE_KEYS);
  });

  it('removes the role’s unchecked pages and the person’s exceptions', () => {
    const rolePages = PAGE_KEYS.filter((k) => k !== 'crosssell');
    const seen = visiblePages('growth', rolePages, ['groupements']);
    expect(seen).not.toContain('crosssell');
    expect(seen).not.toContain('groupements');
    expect(seen).toContain('growth');
  });

  it('treats a user without a custom role as seeing every page of their level', () => {
    expect(visiblePages('reader', null, null)).toEqual(PAGE_KEYS);
  });

  it('maps only page-specific API prefixes, never look-alike paths or shared data', () => {
    expect(pageForApi('/api/crosssell')).toBe('crosssell');
    expect(pageForApi('/api/crosssell/export.csv?x=1')).toBe('crosssell');
    expect(pageForApi('/api/crosssellers')).toBeNull();
    expect(pageForApi('/api/organizations/123')).toBeNull();
    expect(pageForApi('/api/auth/me')).toBeNull();
  });

  it('maps front-end paths to pages, leaving the dashboard and admin unconfigurable', () => {
    expect(pageForPath('/cross-sell')).toBe('crosssell');
    expect(pageForPath('/officines/abc')).toBe('organizations');
    expect(pageForPath('/')).toBeNull();
    expect(pageForPath('/admin')).toBeNull();
  });
});
