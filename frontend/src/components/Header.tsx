import { Bell, Clapperboard, LogIn, LogOut, Ticket, UserRound } from 'lucide-react';
import { Link, NavLink, useNavigate } from 'react-router';
import { useAuth } from '../state/AuthContext.tsx';
import { useCheckoutSessions } from '../state/CheckoutContext.tsx';
import { Button, buttonClass } from './ui/Button.tsx';

export function Logo() {
  return (
    <span className="flex items-center gap-2.5">
      <svg viewBox="0 0 32 32" className="size-8" aria-hidden>
        <rect width="32" height="32" rx="9" fill="#0F1720" />
        <path
          d="M8 22V10l8 6 8-6v12"
          fill="none"
          stroke="#14B8A6"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="16" cy="16" r="2.25" fill="#14B8A6" />
      </svg>
      <span className="font-display text-xl font-semibold tracking-tight text-mist-50">FairShot</span>
    </span>
  );
}

export function Header() {
  const { user, requestLogin, logout } = useAuth();
  const { clear } = useCheckoutSessions();
  const navigate = useNavigate();

  const signOut = () => {
    logout();
    clear();
    navigate('/');
  };

  return (
    <header className="sticky top-0 z-30 border-b border-ink-700/70 bg-ink-950/80 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
        <Link to="/" className="rounded-lg" aria-label="FairShot home">
          <Logo />
        </Link>
        <nav className="flex items-center gap-2" aria-label="Account">
          {user?.role === 'THEATER_ADMIN' ? (
            <NavLink
              to="/admin"
              data-testid="nav-admin"
              className={({ isActive }) => buttonClass('ghost', 'sm', isActive ? 'bg-ink-800 text-mist-50' : '')}
            >
              <Clapperboard className="size-4 text-teal-500" aria-hidden />
              <span className="hidden sm:inline">Admin</span>
              <span className="sr-only sm:hidden">Admin</span>
            </NavLink>
          ) : (
            <>
              <NavLink
                to="/tickets"
                data-testid="nav-my-tickets"
                className={({ isActive }) => buttonClass('ghost', 'sm', isActive ? 'bg-ink-800 text-mist-50' : '')}
              >
                <Ticket className="size-4 text-teal-500" aria-hidden />
                <span className="hidden sm:inline">My tickets</span>
                <span className="sr-only sm:hidden">My tickets</span>
              </NavLink>
              <NavLink
                to="/notifications"
                data-testid="nav-notifications"
                className={({ isActive }) => buttonClass('ghost', 'sm', isActive ? 'bg-ink-800 text-mist-50' : '')}
              >
                <Bell className="size-4 text-teal-500" aria-hidden />
                <span className="hidden sm:inline">Inbox</span>
                <span className="sr-only sm:hidden">Inbox</span>
              </NavLink>
            </>
          )}
          {user ? (
            <>
              <span
                className="hidden items-center gap-2 rounded-full bg-ink-800 px-3 py-1.5 text-sm text-mist-200 sm:flex"
                data-testid="nav-user-name"
              >
                <UserRound className="size-4 text-teal-500" aria-hidden />
                {user.displayName}
                {user.role === 'THEATER_ADMIN' && <span className="text-xs text-mist-500">· admin</span>}
              </span>
              <Button variant="ghost" size="sm" onClick={signOut} icon={<LogOut className="size-4" aria-hidden />} data-testid="nav-logout-button">
                Sign out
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
              Sign in
            </Button>
          )}
        </nav>
      </div>
    </header>
  );
}
