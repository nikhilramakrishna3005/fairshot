import { ShieldAlert } from 'lucide-react';
import {
  VISA_INDEPENDENCE_NOTICE,
  VISA_NOT_OFFICIAL_NOTICE,
  VISA_PRIVACY_NOTICE,
} from '../../features/reservations/domainCopy.ts';

/**
 * The independence and privacy notice every visa page carries. {@code disclaimer} is the
 * backend's own text when the page has loaded a visa resource.
 */
export function VisaNotice({ disclaimer, className = '' }: { disclaimer?: string; className?: string }) {
  return (
    <aside
      data-testid="visa-disclaimer"
      aria-label="Independent simulation notice"
      className={`flex gap-3 rounded-2xl border border-ink-700 bg-ink-850/80 p-4 text-xs leading-relaxed text-mist-400 ${className}`}
    >
      <ShieldAlert className="mt-0.5 size-4 shrink-0 text-teal-500" aria-hidden />
      <div className="space-y-1">
        {disclaimer ? (
          <>
            <p className="font-medium text-mist-200" data-testid="visa-backend-disclaimer">{disclaimer}</p>
            <p>{VISA_NOT_OFFICIAL_NOTICE}</p>
          </>
        ) : (
          <p className="font-medium text-mist-200">{VISA_INDEPENDENCE_NOTICE}</p>
        )}
        <p>{VISA_PRIVACY_NOTICE}</p>
      </div>
    </aside>
  );
}

export function SimulatedTag({ children = 'Simulated' }: { children?: string }) {
  return (
    <span className="inline-flex items-center rounded-full border border-ink-700 bg-ink-900 px-2 py-0.5 text-[0.65rem] font-semibold tracking-wide text-mist-400 uppercase">
      {children}
    </span>
  );
}
