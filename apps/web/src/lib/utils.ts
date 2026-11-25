import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export const cn = (...inputs: ClassValue[]): string => twMerge(clsx(inputs));

const dateFmt = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' });
const dateTimeFmt = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const numFmt = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
const eurFmt = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0, notation: 'compact' });

export const fmtDate = (d: string | Date | null | undefined): string => (d ? dateFmt.format(new Date(d)) : '—');
export const fmtDateTime = (d: string | Date | null | undefined): string => (d ? dateTimeFmt.format(new Date(d)) : '—');
export const fmtNum = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : numFmt.format(n));
export const fmtEur = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : eurFmt.format(n));
export const fmtSigned = (n: number): string => `${n > 0 ? '+' : ''}${numFmt.format(n)}`;

export function fmtAgo(d: string | Date | null | undefined): string {
  if (!d) return '—';
  const days = Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000);
  if (days <= 0) return "aujourd'hui";
  if (days === 1) return 'hier';
  if (days < 30) return `il y a ${days} j`;
  if (days < 365) return `il y a ${Math.floor(days / 30)} mois`;
  return `il y a ${Math.floor(days / 365)} an(s)`;
}

export const pct = (n: number, d: number): string => (d ? `${Math.round((n / d) * 100)} %` : '—');
