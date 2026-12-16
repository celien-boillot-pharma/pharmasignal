/**
 * Pure helpers to tell a real move of a pharmacy from a mere rewording of its address in FINESS (ADR 0023).
 */

const ABBREVIATIONS: Record<string, string> = {
  av: 'avenue',
  ave: 'avenue',
  bd: 'boulevard',
  bld: 'boulevard',
  boul: 'boulevard',
  r: 'rue',
  pl: 'place',
  pla: 'place',
  rte: 'route',
  ch: 'chemin',
  che: 'chemin',
  chem: 'chemin',
  imp: 'impasse',
  all: 'allee',
  fbg: 'faubourg',
  faub: 'faubourg',
  st: 'saint',
  ste: 'sainte',
  crs: 'cours',
  qu: 'quai',
  qua: 'quai',
  sq: 'square',
  res: 'residence',
  cc: 'centre commercial',
  ccial: 'commercial',
  ctre: 'centre',
  lot: 'lotissement',
  za: 'zone',
  zac: 'zone',
  zi: 'zone',
  prom: 'promenade',
  pass: 'passage',
  sent: 'sentier',
  vla: 'villa',
  hle: 'halle',
  gal: 'galerie',
  mte: 'montee',
  rpt: 'rond point',
  rd: 'route',
};

/** Normalized address: lower case, no accents, abbreviations expanded, punctuation removed. */
export function addressKey(line: string | null | undefined): string {
  if (!line) return '';
  return line
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .map((t) => ABBREVIATIONS[t] ?? t)
    .join(' ');
}

/** Great-circle distance in metres. */
export function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

const tokens = (k: string) => new Set(k.split(' ').filter(Boolean));

export interface Located {
  addressLine: string | null;
  inseeCode: string | null;
  lat: number | null;
  lng: number | null;
}

/** Minimum move, in metres, for a changed address to count as a transfer (below: geocoding noise or a rewording). */
export const MIN_MOVE_METERS = 150;

/**
 * True when the pharmacy really moved: another commune, or a different street address confirmed by the coordinates
 * (more than 150 m), or, without coordinates, a clearly different address (less than 60 % of words in common).
 */
export function hasMoved(before: Located, after: Located): boolean {
  if (!before.addressLine || !after.addressLine) return false;
  if (before.inseeCode && after.inseeCode && before.inseeCode !== after.inseeCode) return true;
  const a = addressKey(before.addressLine);
  const b = addressKey(after.addressLine);
  if (a === b) return false;
  if (before.lat != null && before.lng != null && after.lat != null && after.lng != null) {
    return (
      distanceMeters({ lat: before.lat, lng: before.lng }, { lat: after.lat, lng: after.lng }) >
      MIN_MOVE_METERS
    );
  }
  const ta = tokens(a);
  const tb = tokens(b);
  const common = [...ta].filter((t) => tb.has(t)).length;
  return common / new Set([...ta, ...tb]).size < 0.6;
}
