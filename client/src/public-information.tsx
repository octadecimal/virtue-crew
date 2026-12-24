import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { Brand, Intro } from './ui';

export const privacyEmail = 'virtuecrewapp@gmail.com';
const deletionSignIn = `/login?${new URLSearchParams({ next: '/profile#account' })}`;
const deletionEmail = `mailto:${privacyEmail}?subject=${encodeURIComponent('Virtue Crew account deletion')}`;

export function PublicInformation() {
  const { state } = useLocation();
  const destination = typeof state?.termsReturn === 'string' && state.termsReturn.startsWith('/') && !state.termsReturn.startsWith('//') ? state.termsReturn : '/';
  return (
    <main className="mx-auto max-w-2xl px-4 py-8 sm:px-6">
      <header className="mb-6 space-y-3">
        <Brand />
        <Link to={destination} className="back-link"><span aria-hidden="true" className="mr-1">←</span>Back to Virtue Crew</Link>
      </header>
      <Outlet />
      <nav aria-label="Virtue Crew information" className="mt-8 flex flex-wrap gap-x-5 gap-y-2 border-t border-border pt-4">
        <NavLink className="text-link" to="/privacy" state={state}>Privacy policy</NavLink>
        <NavLink className="text-link" to="/terms" state={state}>Terms of Service</NavLink>
        <NavLink className="text-link" to="/account-deletion" state={state}>Account deletion</NavLink>
        <Link className="text-link" to="/login">Sign in</Link>
      </nav>
    </main>
  );
}

export function AccountDeletion() {
  return (
    <article>
      <Intro title="Delete your Virtue Crew account" />
      <div className="space-y-6">
        <section className="space-y-2">
          <h2>Delete your account from Profile</h2>
          <p>Sign in to Virtue Crew. Open <strong>Profile</strong>, select <strong>Account</strong>, then choose <strong>Delete my account</strong>. Enter your current password or verify your connected Google account if you only use Google. Select <strong>Delete my account</strong> again to confirm.</p>
          <Link className="button primary inline-flex" to={deletionSignIn}>Sign in to delete your account</Link>
        </section>
        <section className="space-y-2">
          <h2>If you can’t sign in</h2>
          <p>Email {privacyEmail} with your Virtue Crew username and display name. We’ll ask you to confirm your identity before deleting the account. Do not send your password.</p>
          <a className="text-link" href={deletionEmail}>Email a deletion request</a>
        </section>
        <section className="space-y-2">
          <h2>What happens to your data</h2>
          <p>Deletion removes your profile, availability, RSVPs, sign-in sessions, notification registrations, account access links, and your Crew Chat messages, announcements, and meetup photo uploads from the live database. It also removes direct conversations you participated in for both people and removes meetups you organized, including everyone’s RSVPs and photos.</p>
          <p>Existing activity log entries, including recorded display names and the deletion itself, remain until each entry’s 90-day retention period ends. Earlier backups may still contain copies of deleted data.</p>
          <p>Submitted reports and their evidence remain available to crew administrators for 90 days after submission.</p>
        </section>
      </div>
    </article>
  );
}
