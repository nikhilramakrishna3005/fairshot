/** Whole seconds left until {@code expiresAt}, corrected by optional client/server skew. Clamped at 0. */
export function remainingSeconds(expiresAt: string, now: Date, skewMs = 0): number {
  const leftMs = Date.parse(expiresAt) - (now.getTime() + skewMs);
  if (Number.isNaN(leftMs) || leftMs <= 0) return 0;
  return Math.floor(leftMs / 1000);
}

/** Formats a non-negative second count as {@code m:ss} (minutes unpadded). */
export function formatMmSs(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
