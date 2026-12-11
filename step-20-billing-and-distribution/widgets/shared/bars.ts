// Bar lengths relative to the biggest value, from whole cents (BigInt), so no
// float rounding decides which bar is longer. A value that isn't money gets 0.
import { parseCents } from "./format";

export function barShares(values: string[]): number[] {
  const cents = values.map((v) => parseCents(v) ?? 0n);
  const max = cents.reduce((a, b) => (b > a ? b : a), 0n);
  if (max === 0n) return cents.map(() => 0);
  return cents.map((c) => Number((c * 1000n) / max) / 1000);
}
