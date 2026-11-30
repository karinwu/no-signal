// US units throughout Phase 1: miles and feet.
const KM_TO_MI = 0.621371;
const M_TO_FT = 3.28084;

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

export const miles = (km: number) => `${number.format(km * KM_TO_MI)} mi`;
export const feet = (m: number) => `${number.format(m * M_TO_FT)} ft`;

/** Accuracy radius: feet when small, miles when large. */
export const accuracy = (m: number) => (m < 1609 ? `±${feet(m)}` : `±${miles(m / 1000)}`);

export function megabytes(bytes: number): string {
  const mb = bytes / 1_000_000;
  return `${mb < 10 ? mb.toFixed(1) : number.format(mb)} MB`;
}

export function age(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min ago`;
}

/** Escapes text for safe use inside HTML. */
export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
