import { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { Lock, Shuffle, UserRound } from 'lucide-react';

// Purely decorative: these people, arrival order and positions are invented for the
// illustration and are labeled as such on screen. Nothing here reflects live queue data.
const PEOPLE = [
  { id: 'a', tone: 'bg-teal-300' },
  { id: 'b', tone: 'bg-sky-300' },
  { id: 'c', tone: 'bg-amber-300' },
  { id: 'd', tone: 'bg-rose-300' },
  { id: 'e', tone: 'bg-violet-200' },
  { id: 'f', tone: 'bg-lime-300' },
];
const SHUFFLE_MS = 2_600;

function shuffled<T>(items: readonly T[], seed: number): T[] {
  const result = [...items];
  let state = seed;
  for (let index = result.length - 1; index > 0; index--) {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    const swap = state % (index + 1);
    [result[index], result[swap]] = [result[swap]!, result[index]!];
  }
  return result;
}

function Token({ tone, size = 'size-9' }: { tone: string; size?: string }) {
  return (
    <span className={`grid ${size} place-items-center rounded-full ${tone} text-[#0F1720] shadow-[0_0_0_3px_rgb(15_23_32)]`}>
      <UserRound className="size-4" aria-hidden />
    </span>
  );
}

export function AdmissionIllustration() {
  const reduceMotion = useReducedMotion();
  const [round, setRound] = useState(1);

  useEffect(() => {
    if (reduceMotion) return;
    const timer = setInterval(() => setRound((value) => value + 1), SHUFFLE_MS);
    return () => clearInterval(timer);
  }, [reduceMotion]);

  const drawn = shuffled(PEOPLE, round * 7 + 3);

  return (
    <figure
      data-testid="admission-illustration"
      className="relative isolate overflow-hidden rounded-[2rem] bg-[#0F1720] p-6 text-slate-300 shadow-2xl ring-1 ring-white/5 sm:p-8"
      aria-labelledby="illustration-caption"
    >
      <div className="pointer-events-none absolute -top-24 -right-20 -z-10 size-80 rounded-full bg-teal-400/20 blur-3xl" aria-hidden />
      <div className="flex items-center justify-between gap-3">
        <span data-testid="illustration-label" className="rounded-full bg-white/10 px-3 py-1 text-[0.7rem] font-semibold tracking-[0.16em] text-white uppercase ring-1 ring-white/15">
          Illustration · not live data
        </span>
        <Shuffle className="size-4 text-teal-300" aria-hidden />
      </div>

      <div className="mt-6 grid gap-6 sm:grid-cols-[1fr_auto_1.15fr] sm:items-center" aria-hidden>
        <div>
          <p className="text-xs font-semibold text-white">Join any time in the window</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {PEOPLE.map((person, index) => (
              <motion.span key={person.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 + index * 0.08 }}>
                <Token tone={person.tone} />
              </motion.span>
            ))}
          </div>
          <p className="mt-3 text-xs text-slate-400">Arrival time does not matter.</p>
        </div>

        <div className="hidden h-px w-10 bg-gradient-to-r from-white/0 via-teal-300/70 to-white/0 sm:block" />

        <div>
          <p className="text-xs font-semibold text-white">Randomized order, one turn at a time</p>
          <ol className="mt-3 space-y-1.5">
            {drawn.map((person, index) => (
              <motion.li
                key={person.id}
                layout
                transition={{ type: 'spring', stiffness: 260, damping: 30 }}
                className={`flex items-center gap-3 rounded-xl px-2.5 py-1.5 ${
                  index === 0 ? 'bg-teal-300/15 ring-1 ring-teal-300/40' : index === 1 ? 'bg-amber-300/10 ring-1 ring-amber-300/30' : 'bg-white/[0.03]'
                }`}
              >
                <span className="w-4 text-right text-xs font-semibold text-slate-400 tabular-nums">{index + 1}</span>
                <Token tone={person.tone} size="size-7" />
                <span className="ml-auto text-[0.7rem] font-medium">
                  {index === 0 ? (
                    <span className="text-teal-300">Admitted</span>
                  ) : index === 1 ? (
                    <span className="inline-flex items-center gap-1 text-amber-200"><Lock className="size-3" />Exclusive offer</span>
                  ) : (
                    <span className="text-slate-400">Waiting</span>
                  )}
                </span>
              </motion.li>
            ))}
          </ol>
        </div>
      </div>

      <figcaption id="illustration-caption" className="mt-6 border-t border-white/10 pt-4 text-xs leading-relaxed text-slate-300">
        Illustration: everyone who joins during the registration window is placed in a random order. Each admission and
        each released appointment goes to exactly one person at a time.
      </figcaption>
    </figure>
  );
}
