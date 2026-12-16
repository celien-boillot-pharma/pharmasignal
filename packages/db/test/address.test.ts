import { describe, expect, it } from 'vitest';
import { addressKey, distanceMeters, hasMoved } from '../src/address.js';

const at = (
  addressLine: string | null,
  inseeCode: string | null = '35288',
  lat: number | null = null,
  lng: number | null = null,
) => ({ addressLine, inseeCode, lat, lng });

describe('address helpers (FINESS transfers, ADR 0023)', () => {
  it('normalizes accents, case, punctuation and common abbreviations', () => {
    expect(addressKey('12, Av. du Général-de-Gaulle')).toBe('12 avenue du general de gaulle');
    expect(addressKey('12 AVENUE DU GENERAL DE GAULLE')).toBe('12 avenue du general de gaulle');
    expect(addressKey('3 bd St-Michel')).toBe('3 boulevard saint michel');
    expect(addressKey(null)).toBe('');
  });

  it('measures distances', () => {
    expect(Math.round(distanceMeters({ lat: 48.6493, lng: -2.0257 }, { lat: 48.6493, lng: -2.0257 }))).toBe(
      0,
    );
    const d = distanceMeters({ lat: 48.8566, lng: 2.3522 }, { lat: 48.8666, lng: 2.3522 });
    expect(d).toBeGreaterThan(1100);
    expect(d).toBeLessThan(1120);
  });

  it('ignores rewordings and geocoding noise', () => {
    expect(hasMoved(at('12, Av. du Général-de-Gaulle'), at('12 AVENUE DU GENERAL DE GAULLE'))).toBe(false);
    expect(
      hasMoved(
        at('12 rue de la Paix', '35288', 48.1, -1.6),
        at('12 r. de la Paix (centre)', '35288', 48.1003, -1.6),
      ),
    ).toBe(false);
    expect(hasMoved(at(null), at('1 rue Neuve'))).toBe(false);
  });

  it('detects a move: other commune, coordinates more than 150 m away, or a clearly different address', () => {
    expect(hasMoved(at('1 place du Marché', '35288'), at('1 place du Marché', '35238'))).toBe(true);
    expect(
      hasMoved(at('12 rue de la Paix', '35288', 48.1, -1.6), at('40 avenue Janvier', '35288', 48.105, -1.6)),
    ).toBe(true);
    expect(hasMoved(at('12 rue de la Paix'), at('Centre commercial Grand Quartier'))).toBe(true);
  });
});
