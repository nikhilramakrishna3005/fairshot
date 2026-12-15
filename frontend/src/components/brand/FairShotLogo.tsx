/**
 * The FairShot mark: a ring split into three equal shares with one share lit — an equal chance,
 * with one turn granted at a time. Kept in sync with public/favicon.svg.
 */
export function FairShotMark({ className = 'size-8', title }: { className?: string; title?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} role={title ? 'img' : undefined} aria-hidden={title ? undefined : true}>
      {title && <title>{title}</title>}
      <rect width="32" height="32" rx="9" fill="#0F1720" />
      <g fill="none" strokeWidth="3" strokeLinecap="round">
        <path d="M17.91 7.72A8.5 8.5 0 0 1 24.13 18.49" stroke="#2DD4BF" />
        <path d="M22.22 21.8A8.5 8.5 0 0 1 9.78 21.8" stroke="#64748B" />
        <path d="M7.87 18.49A8.5 8.5 0 0 1 14.09 7.72" stroke="#64748B" />
      </g>
      <circle cx="16" cy="16" r="2.4" fill="#2DD4BF" />
    </svg>
  );
}

export function Logo() {
  return (
    <span className="flex items-center gap-2.5">
      <FairShotMark />
      <span className="font-display text-xl font-semibold tracking-tight text-mist-50">
        Fair<span className="text-teal-500">Shot</span>
      </span>
    </span>
  );
}
