/**
 * The movie pages are Cinéva's reference app, kept at /movies for the benchmarks' FCFS baseline and for theater
 * admins. The visa experience does not link to them, so its navigation shows Movies only on cinema pages.
 */
const CINEMA_PATHS = [/^\/movies(\/|$)/, /^\/showtimes\//, /^\/admin(\/|$)/];

export function isCinemaPath(pathname: string): boolean {
  return CINEMA_PATHS.some((pattern) => pattern.test(pathname));
}
