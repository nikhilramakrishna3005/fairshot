import { useEffect } from 'react';
import { MotionConfig } from 'motion/react';
import { BrowserRouter, Outlet, Route, Routes, useLocation } from 'react-router';
import { AuthProvider } from './state/AuthContext.tsx';
import { CheckoutProvider } from './state/CheckoutContext.tsx';
import { Header } from './components/Header.tsx';
import { LoginDialog } from './components/LoginDialog.tsx';
import { ButtonLink } from './components/ui/Button.tsx';
import { StateMessage } from './components/ui/StateMessage.tsx';
import { VisaLandingPage } from './pages/VisaLandingPage.tsx';
import { AppointmentsPage } from './pages/AppointmentsPage.tsx';
import { AppointmentSlotPage } from './pages/AppointmentSlotPage.tsx';
import { DiscoverPage } from './pages/DiscoverPage.tsx';
import { MoviePage } from './pages/MoviePage.tsx';
import { SeatsPage } from './pages/SeatsPage.tsx';
import { CheckoutPage } from './pages/CheckoutPage.tsx';
import { ConfirmationPage } from './pages/ConfirmationPage.tsx';
import { MyTicketsPage } from './pages/MyTicketsPage.tsx';
import { NotificationsPage } from './pages/NotificationsPage.tsx';
import { AdminPage } from './pages/AdminPage.tsx';

function ScrollToTop() {
  const { pathname } = useLocation();
  // Block body on purpose: newer browsers return a Promise from scrollTo, which React would
  // otherwise treat as the effect's cleanup function.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

function Layout() {
  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#main" className="sr-only z-50 rounded-lg bg-teal-500 px-4 py-2 text-white focus:not-sr-only focus:fixed focus:top-3 focus:left-3">
        Skip to content
      </a>
      <ScrollToTop />
      <Header />
      <main id="main" className="flex-1">
        <Outlet />
      </main>
      <footer className="border-t border-ink-700/70 px-4 py-8 text-center text-xs leading-relaxed text-mist-400" data-testid="site-footer">
        <p className="mx-auto max-w-3xl">
          FairShot is an independent simulation of fair-access reservation technology. It is not affiliated with the
          U.S. Department of State, any U.S. embassy or consulate, or any cinema. Appointments, fees and payments are
          simulated; no real money moves.
        </p>
      </footer>
      <LoginDialog />
    </div>
  );
}

function NotFoundPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-20">
      <StateMessage
        block
        title="Page not found"
        action={
          <>
            <ButtonLink to="/appointments">Find appointments</ButtonLink>
            <ButtonLink to="/movies" variant="secondary">Browse movies</ButtonLink>
          </>
        }
      >
        The page you were looking for does not exist.
      </StateMessage>
    </div>
  );
}

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <BrowserRouter>
        <AuthProvider>
          <CheckoutProvider>
            <Routes>
              <Route element={<Layout />}>
                <Route index element={<VisaLandingPage />} />
                <Route path="appointments" element={<AppointmentsPage />} />
                <Route path="appointments/:slotId" element={<AppointmentSlotPage />} />
                <Route path="movies" element={<DiscoverPage />} />
                <Route path="movies/:movieId" element={<MoviePage />} />
                <Route path="showtimes/:showtimeId/seats" element={<SeatsPage />} />
                <Route path="checkout/:holdId" element={<CheckoutPage />} />
                <Route path="bookings/:bookingId" element={<ConfirmationPage />} />
                <Route path="tickets" element={<MyTicketsPage />} />
                <Route path="notifications" element={<NotificationsPage />} />
                <Route path="admin" element={<AdminPage />} />
                <Route path="*" element={<NotFoundPage />} />
              </Route>
            </Routes>
          </CheckoutProvider>
        </AuthProvider>
      </BrowserRouter>
    </MotionConfig>
  );
}
