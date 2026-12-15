import { describe, expect, it } from 'vitest';
import { nameKey } from '../src/sync-service.js';

describe('nameKey (LinkedIn name → contact match)', () => {
  it('ignores accents, case, emoji and punctuation', () => {
    expect(nameKey('Jean-Éric DUPONT 💊')).toBe('jean eric dupont');
    expect(nameKey('  Céline  Gauret ')).toBe('celine gauret');
  });
  it('refuses a single word (too ambiguous)', () => {
    expect(nameKey('Christelle')).toBeNull();
    expect(nameKey('')).toBeNull();
    expect(nameKey(null)).toBeNull();
  });
});
