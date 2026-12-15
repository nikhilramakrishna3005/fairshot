import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, Languages, Search, Tags, X } from 'lucide-react';
import { motion } from 'motion/react';
import { useAuth } from '../state/AuthContext.tsx';
import { useAsync } from '../hooks/useAsync.ts';
import { fetchShowtimes, groupByMovie, resultSummary, uniqueGenres, uniqueLanguages } from '../features/discovery/showtimes.ts';
import { useCityAndDate } from '../features/discovery/useCityAndDate.ts';
import { addDays, longDate } from '../lib/dates.ts';
import { describeError } from '../lib/errors.ts';
import { CitySelect, Select } from '../components/CitySelect.tsx';
import { DateStrip } from '../components/DateStrip.tsx';
import { MovieCard, MovieCardSkeleton } from '../components/MovieCard.tsx';
import { Poster } from '../components/Poster.tsx';
import { Button } from '../components/ui/Button.tsx';
import { StateMessage } from '../components/ui/StateMessage.tsx';

const SEARCH_DEBOUNCE_MS = 300;

export function DiscoverPage() {
  const { api } = useAuth();
  const cities = useAsync(() => api.cities(), [api]);
  const movies = useAsync(() => api.movies(), [api]);
  const { city, date, today, dates, params, update, setCity, setDate } = useCityAndDate(cities.data);

  const q = params.get('q') ?? '';
  const genre = params.get('genre') ?? '';
  const language = params.get('language') ?? '';
  const [searchText, setSearchText] = useState(q);

  // Follows back/forward navigation without trimming what the user is still typing.
  useEffect(() => {
    setSearchText((current) => (current.trim() === q ? current : q));
  }, [q]);
  useEffect(() => {
    if (searchText.trim() === q) return;
    const timer = setTimeout(() => update({ q: searchText.trim() }), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchText, q, update]);

  const showtimes = useAsync(
    () =>
      city
        ? fetchShowtimes(api, { cityId: city.id, date, q: q || undefined, genre: genre || undefined, language: language || undefined })
        : new Promise<never>(() => {}),
    [api, city?.id, date, q, genre, language],
  );

  const groups = useMemo(() => groupByMovie(showtimes.data ?? [], movies.data ?? []), [showtimes.data, movies.data]);
  const genres = useMemo(() => uniqueGenres(movies.data ?? []), [movies.data]);
  const languages = useMemo(() => uniqueLanguages(movies.data ?? []), [movies.data]);
  const filtered = Boolean(q || genre || language);
  const linkSearch = city ? `?city=${city.id}&date=${date}` : '';
  const featured = movies.data?.slice(0, 4) ?? [];

  const scrollToShowtimes = () => {
    document.getElementById('find-showtimes')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  if (cities.status === 'error' && !cities.data) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-20">
        <StateMessage block tone="error" title="FairShot is not reachable" testId="discover-error" action={<Button onClick={cities.reload}>Try again</Button>}>
          {describeError(cities.error)}
        </StateMessage>
      </div>
    );
  }

  return (
    <div>
      <section className="relative isolate min-h-[calc(100dvh-4rem)] overflow-hidden border-b border-ink-700/60">
        <div className="absolute inset-0" aria-hidden>
          <div className="absolute inset-0 bg-[radial-gradient(70rem_36rem_at_70%_10%,rgb(20_184_166/0.18),transparent_55%),radial-gradient(48rem_30rem_at_10%_90%,rgb(15_118_110/0.1),transparent_50%)]" />
          <div className="absolute inset-y-0 right-0 hidden w-[52%] md:block">
            {featured.map((movie, index) => (
              <motion.div
                key={movie.id}
                initial={{ opacity: 0, x: 40 }}
                animate={{ opacity: 0.55 - index * 0.08, x: 0 }}
                transition={{ duration: 0.7, delay: 0.15 + index * 0.08, ease: [0.22, 1, 0.36, 1] }}
                className="absolute top-[8%] right-[6%] w-[42%] max-w-xs origin-bottom"
                style={{
                  transform: `translate(${index * -18}%, ${index * 6}%) rotate(${(index - 1.5) * 4}deg)`,
                  zIndex: featured.length - index,
                }}
              >
                <Poster title={movie.title} showTitle={false} className="aspect-[2/3] rounded-none shadow-[0_30px_60px_-28px_rgb(15_23_32/0.45)]" />
              </motion.div>
            ))}
            <div className="absolute inset-0 bg-gradient-to-r from-ink-950 via-ink-950/40 to-transparent" />
          </div>
        </div>

        <div className="relative mx-auto flex min-h-[calc(100dvh-4rem)] max-w-7xl flex-col justify-center px-4 py-16 sm:px-6 md:py-20">
          <motion.div
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
            className="max-w-xl"
          >
            <p className="font-display text-5xl leading-none font-semibold tracking-tight text-mist-50 sm:text-7xl md:text-8xl">
              FairShot
            </p>
            <h1 className="mt-6 max-w-md font-display text-2xl leading-snug font-semibold tracking-tight text-mist-50 sm:text-3xl">
              Reserve without the rush.
            </h1>
            <p className="mt-4 max-w-md text-base leading-relaxed text-mist-400 sm:text-lg">
              Fair access to scarce reservations.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Button size="lg" onClick={scrollToShowtimes} data-testid="discover-browse-cta">
                Browse showtimes
                <ArrowDown className="size-4" aria-hidden />
              </Button>
              <Button variant="secondary" size="lg" onClick={scrollToShowtimes}>
                Find a seat
              </Button>
            </div>
          </motion.div>
        </div>
      </section>

      <div className="mx-auto max-w-7xl px-4 pb-20 sm:px-6">
        <section id="find-showtimes" aria-label="Find showtimes" className="surface z-20 mt-8 space-y-4 scroll-mt-20 p-4 sm:p-5 lg:sticky lg:top-16">
          <p className="max-w-2xl text-sm leading-relaxed text-mist-500" data-testid="discover-fairness-note">
            Fair sales randomize admission in an opening window and pass released seats to the next eligible person —
            so scarce showtimes stay fair.
          </p>
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            {cities.data ? (
              <CitySelect cities={cities.data} value={city?.id} onChange={setCity} />
            ) : (
              <div className="skeleton h-11 w-48" />
            )}
            <label className="relative flex flex-1 items-center">
              <span className="sr-only">Search movies</span>
              <Search className="pointer-events-none absolute left-3 size-4 text-mist-500" aria-hidden />
              <input
                type="search"
                value={searchText}
                onChange={(event) => setSearchText(event.target.value)}
                placeholder="Search movies, e.g. Inception"
                data-testid="search-input"
                className="h-11 w-full rounded-xl border border-ink-700 bg-ink-850 pr-3 pl-9 text-sm text-mist-50 placeholder:text-mist-500 hover:border-ink-600 focus:border-teal-400 focus:outline-none"
              />
            </label>
            <div className="grid grid-cols-2 gap-3 lg:flex">
              <Select
                label="Genre"
                value={genre}
                onChange={(value) => update({ genre: value })}
                options={[{ value: '', label: 'All genres' }, ...genres.map((name) => ({ value: name, label: name }))]}
                icon={<Tags className="size-4" aria-hidden />}
                testId="genre-filter"
                className="lg:w-44"
              />
              <Select
                label="Language"
                value={language}
                onChange={(value) => update({ language: value })}
                options={[{ value: '', label: 'All languages' }, ...languages.map((l) => ({ value: l.code, label: l.name }))]}
                icon={<Languages className="size-4" aria-hidden />}
                testId="language-filter"
                className="lg:w-44"
              />
            </div>
          </div>
          <DateStrip dates={dates} selected={date} today={today} onSelect={setDate} />
        </section>

        <section aria-live="polite" aria-busy={showtimes.status === 'loading'} className="mt-8">
          <div className="mb-4 flex items-baseline justify-between gap-4">
            <h2 className="font-display text-2xl font-semibold text-mist-50">{longDate(date)}</h2>
            {showtimes.status === 'success' && (
              <p className="hidden text-sm text-mist-500 sm:block">
                {resultSummary(groups.length, showtimes.data.length)}
              </p>
            )}
          </div>

          {showtimes.status === 'error' ? (
            <StateMessage tone="error" title="Showtimes could not be loaded" testId="discover-error" action={<Button size="sm" onClick={showtimes.reload}>Try again</Button>}>
              {describeError(showtimes.error)}
            </StateMessage>
          ) : showtimes.status === 'loading' && !showtimes.data ? (
            <div className="grid gap-4 lg:grid-cols-2">
              {[0, 1, 2, 3].map((key) => (
                <MovieCardSkeleton key={key} />
              ))}
            </div>
          ) : groups.length === 0 ? (
            <StateMessage
              block
              title={filtered ? 'No showtimes match your filters' : `Nothing showing on ${longDate(date)}`}
              testId="discover-empty"
              action={
                <>
                  {filtered && (
                    <Button variant="secondary" icon={<X className="size-4" aria-hidden />} onClick={() => update({ q: null, genre: null, language: null })}>
                      Clear filters
                    </Button>
                  )}
                  <Button onClick={() => setDate(addDays(date, 1))}>See {longDate(addDays(date, 1))}</Button>
                </>
              }
            >
              {filtered
                ? 'Try a different search, genre or language.'
                : `There are no remaining showtimes${city ? ` in ${city.name}` : ''} for this day.`}
            </StateMessage>
          ) : (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: showtimes.status === 'loading' ? 0.6 : 1 }}
              transition={{ duration: 0.35 }}
              className="grid gap-4 lg:grid-cols-2"
            >
              {groups.map((group, index) => (
                <MovieCard key={group.movieId} group={group} index={index} search={linkSearch} />
              ))}
            </motion.div>
          )}
        </section>
      </div>
    </div>
  );
}
