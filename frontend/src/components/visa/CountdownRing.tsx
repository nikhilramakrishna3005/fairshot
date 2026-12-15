import type { ReactNode } from 'react';

const RADIUS = 52;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/**
 * A progress ring for the waiting-room stage. {@code fraction} is the share of time left (1 → 0),
 * or null for an indeterminate state, which shows a slow sweep instead of fake progress.
 */
export function CountdownRing({
  fraction,
  tone = 'teal',
  children,
}: {
  fraction: number | null;
  tone?: 'teal' | 'amber' | 'muted';
  children: ReactNode;
}) {
  const stroke = tone === 'amber' ? '#FBBF24' : tone === 'muted' ? '#64748B' : '#2DD4BF';
  const length = fraction === null ? CIRCUMFERENCE * 0.18 : Math.max(0, Math.min(1, fraction)) * CIRCUMFERENCE;
  return (
    <div className="relative grid aspect-square w-52 place-items-center sm:w-60">
      <svg viewBox="0 0 120 120" className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx="60" cy="60" r={RADIUS} fill="none" stroke="rgb(148 163 184 / 0.16)" strokeWidth="5" />
        <circle
          cx="60"
          cy="60"
          r={RADIUS}
          fill="none"
          stroke={stroke}
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={`${length} ${CIRCUMFERENCE}`}
          className={
            fraction === null
              ? 'origin-center animate-[spin_3.2s_linear_infinite]'
              : 'transition-[stroke-dasharray] duration-1000 ease-linear'
          }
        />
      </svg>
      <div className="relative flex flex-col items-center px-6 text-center">{children}</div>
    </div>
  );
}
