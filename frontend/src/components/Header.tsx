import type { ReactNode } from 'react';
import { Bell, CalendarCheck, Clapperboard, Film, LogIn, LogOut, Ticket, UserRound } from 'lucide-react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { isCinemaPath } from '../features/reservations/navigation.ts';
import { useAuth } from '../state/AuthContext.tsx';
import { useCheckoutSessions } from '../state/CheckoutContext.tsx';
import { Button, buttonClass } from './ui/Button.tsx';
import { Logo } from './brand/FairShotLogo.tsx';

function NavItem({ to, testId, icon, label, end }: { to: string; testId: string; icon: ReactNode; label: string; end?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      data-testid={testId}
      className={({ isActive }) => buttonClass('ghost', 'sm', isActive ? 'bg-ink-800 text-mist-50' : '')}
    >
      {icon}
      <span className="hidden sm:inline">{label}</span>
      <span className="sr-only sm:hidden">{label}</span>
    </NavLink>
  );
}

export function Header() {
  const { user, requestLogin, logout } = useAuth();
  const { clear } = useCheckoutSessions();
  const navigate = useNavigate();
  const cinema = isCinemaPath(useLocation().pathname);

  const signOut = () => {
    logout();
    clear();
    navigate('/');
  };

  return (
    <header className="sticky top-0 z-30 border-b border-ink-700/70 bg-ink-950/80 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:gap-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-3 sm:gap-6">
          <Link to="/" className="shrink-0 rounded-lg" aria-label="FairShot home">
            <Logo />
          </Link>
          <nav className="flex items-center gap-1" aria-label="Primary">
            <NavItem to="/appointments" testId="nav-appointments" label="Appointments" icon={<CalendarCheck className="size-4 text-teal-500" aria-hidden />} />
            {cinema && <NavItem to="/movies" testId="nav-movies" label="Movies" icon={<Film className="size-4 text-teal-500" aria-hidden />} />}
          </nav>
        </div>
        <nav className="flex items-center gap-1 border-l border-ink-700 pl-2 sm:gap-2 sm:border-0 sm:pl-0" aria-label="Account">
          {user?.role === 'THEATER_ADMIN' ? (
            <NavItem to="/admin" testId="nav-admin" label="Admin" icon={<Clapperboard className="size-4 text-teal-500" aria-hidden />} />
          ) : (
            <>
              <NavItem to="/tickets" testId="nav-my-tickets" label="My reservations" icon={<Ticket className="size-4 text-teal-500" aria-hidden />} />
              <NavItem to="/notifications" testId="nav-notifications" label="Inbox" icon={<Bell className="size-4 text-teal-500" aria-hidden />} />
            </>
          )}
          {user ? (
            <>
              <span
                className="hidden items-center gap-2 rounded-full bg-ink-800 px-3 py-1.5 text-sm text-mist-200 lg:flex"
                data-testid="nav-user-name"
              >
                <UserRound className="size-4 text-teal-500" aria-hidden />
                {user.displayName}
                {user.role === 'THEATER_ADMIN' && <span className="text-xs text-mist-500">· admin</span>}
              </span>
              <Button variant="ghost" size="sm" onClick={signOut} icon={<LogOut className="size-4" aria-hidden />} data-testid="nav-logout-button">
                <span className="hidden sm:inline">Sign out</span>
                <span className="sr-only sm:hidden">Sign out</span>
              </Button>
            </>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void requestLogin()}
              icon={<LogIn className="size-4" aria-hidden />}
              data-testid="nav-login-button"
            >
              <span className="hidden sm:inline">Sign in</span>
              <span className="sr-only sm:hidden">Sign in</span>
            </Button>
          )}
        </nav>
      </div>
    </header>
  );
}
