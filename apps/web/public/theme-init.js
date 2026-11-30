/* global localStorage, matchMedia, document */
// Applies the saved theme before the first paint (separate file: the production CSP forbids inline scripts).
try {
  const t = localStorage.getItem('pg-theme');
  if (t === 'dark' || (!t && matchMedia('(prefers-color-scheme: dark)').matches)) document.documentElement.classList.add('dark');
} catch {
  /* storage unavailable */
}
