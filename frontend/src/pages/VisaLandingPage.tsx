import { ArrowRight, CalendarCheck, Gauge, KeyRound, Shuffle, Users } from 'lucide-react';
import { motion } from 'motion/react';
import { AdmissionIllustration } from '../components/visa/AdmissionIllustration.tsx';
import { VisaNotice } from '../components/visa/VisaNotice.tsx';
import { ButtonLink } from '../components/ui/Button.tsx';

const STEPS = [
  {
    icon: Users,
    title: 'Join the waiting room',
    text: 'Open a protected release and join while registration is open. Joining in the first second or the last gives exactly the same chance.',
  },
  {
    icon: KeyRound,
    title: 'Receive admission',
    text: 'When the window closes, entries are ranked at random. Admissions are issued in that order, each one exclusive and time-limited.',
  },
  {
    icon: CalendarCheck,
    title: 'Reserve your appointment',
    text: 'Admitted applicants choose an open interview slot and finish a simulated checkout. A released slot is offered to the next person in line.',
  },
];

const ease = [0.22, 1, 0.36, 1] as const;

export function VisaLandingPage() {
  return (
    <div>
      <section className="relative isolate overflow-hidden border-b border-ink-700/60">
        <div className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(60rem_30rem_at_85%_0%,rgb(20_184_166/0.16),transparent_60%)]" aria-hidden />
        <div className="mx-auto grid max-w-7xl items-center gap-12 px-4 py-14 sm:px-6 sm:py-20 lg:grid-cols-[1.05fr_1fr] lg:py-24">
          <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease }}>
            <p className="eyebrow text-mist-400">Fair-access appointment platform</p>
            <h1 data-testid="landing-headline" className="mt-4 font-display text-5xl leading-[1.02] font-semibold tracking-tight text-mist-50 sm:text-6xl lg:text-7xl">
              Fair access.{' '}
              <span className="bg-gradient-to-r from-teal-600 to-teal-400 bg-clip-text text-transparent">Not fastest access.</span>
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-relaxed text-mist-400">
              When interview appointments are scarce, every release becomes a race. Scripts, refresh loops and the fastest
              connection win; everyone else sees “no appointments available.” FairShot replaces the race with a randomized
              waiting room and exclusive, one-at-a-time admission.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <ButtonLink to="/appointments" size="lg" data-testid="landing-find-appointments">
                Find appointments <ArrowRight className="size-4" aria-hidden />
              </ButtonLink>
              <a href="#how-it-works" className="inline-flex h-13 items-center rounded-xl px-4 text-sm font-medium text-mist-200 hover:bg-ink-800">
                How it works
              </a>
            </div>
            <p className="mt-6 max-w-xl text-xs leading-relaxed text-mist-400">
              Independent simulation. Not affiliated with the U.S. Department of State or any U.S. embassy or consulate.
            </p>
          </motion.div>
          <motion.div initial={{ opacity: 0, y: 18, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.7, delay: 0.1, ease }}>
            <AdmissionIllustration />
          </motion.div>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-20" aria-labelledby="race-title">
        <div className="grid gap-10 lg:grid-cols-[0.9fr_1.1fr]">
          <div>
            <p className="eyebrow text-mist-400">Why it matters</p>
            <h2 id="race-title" className="mt-3 font-display text-3xl font-semibold tracking-tight text-mist-50 sm:text-4xl">
              Scarcity shouldn’t reward reflexes.
            </h2>
            <p className="mt-4 text-base leading-relaxed text-mist-400">
              A first-come, first-served release decides who gets an appointment in milliseconds. FairShot moves the decision
              out of that moment: arrival speed stops mattering, and inventory is never up for grabs while people are waiting.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="surface p-6">
              <Gauge className="size-5 text-mist-400" aria-hidden />
              <h3 className="mt-4 font-semibold text-mist-50">Speed-based release</h3>
              <ul className="mt-3 space-y-2 text-sm leading-relaxed text-mist-400">
                <li>Whoever clicks first claims the slot.</li>
                <li>Released slots go to whoever refreshes fastest.</li>
                <li>Automated tools and fast networks have the edge.</li>
              </ul>
            </div>
            <div className="rounded-2xl bg-[#0F1720] p-6 text-slate-300 shadow-card">
              <Shuffle className="size-5 text-teal-300" aria-hidden />
              <h3 className="mt-4 font-semibold text-white">FairShot release</h3>
              <ul className="mt-3 space-y-2 text-sm leading-relaxed">
                <li>Equal chance for everyone in the registration window.</li>
                <li>One exclusive admission per person, one at a time.</li>
                <li>Released slots are offered to the next person in line.</li>
              </ul>
            </div>
          </div>
        </div>
        <p className="mt-6 max-w-3xl text-xs leading-relaxed text-mist-400">
          FairShot reduces the advantage of speed. It does not verify identities and does not stop one person from using
          several accounts.
        </p>
      </section>

      <section id="how-it-works" className="border-y border-ink-700/60 bg-ink-900/60" aria-labelledby="steps-title">
        <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-20">
          <p className="eyebrow text-mist-400">How it works</p>
          <h2 id="steps-title" className="mt-3 font-display text-3xl font-semibold tracking-tight text-mist-50 sm:text-4xl">Three steps. No race.</h2>
          <ol className="mt-10 grid gap-5 md:grid-cols-3" data-testid="landing-steps">
            {STEPS.map(({ icon: Icon, title, text }, index) => (
              <motion.li
                key={title}
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.45, delay: 0.3 + index * 0.08, ease }}
                className="surface relative p-6"
              >
                <span className="font-display text-sm font-semibold text-teal-500">0{index + 1}</span>
                <span className="mt-4 grid size-11 place-items-center rounded-xl bg-[#0F1720] text-teal-300">
                  <Icon className="size-5" aria-hidden />
                </span>
                <h3 className="mt-5 font-display text-xl font-semibold text-mist-50">{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-mist-400">{text}</p>
              </motion.li>
            ))}
          </ol>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-20">
        <div className="relative isolate overflow-hidden rounded-[2rem] bg-[#0F1720] px-6 py-12 text-center sm:px-12">
          <div className="pointer-events-none absolute -bottom-24 left-1/2 -z-10 size-[30rem] -translate-x-1/2 rounded-full bg-teal-400/15 blur-3xl" aria-hidden />
          <h2 className="font-display text-3xl font-semibold tracking-tight text-white sm:text-4xl">Browse simulated F-1, B1/B2 and H-1B appointments</h2>
          <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-slate-300">
            Simulated consular locations in India, times in IST, real inventory from the FairShot engine. Fees and payments are simulated.
          </p>
          <ButtonLink to="/appointments" size="lg" variant="onDark" className="mt-8">
            Find appointments <ArrowRight className="size-4" aria-hidden />
          </ButtonLink>
        </div>
        <VisaNotice className="mt-10" />
      </section>
    </div>
  );
}
