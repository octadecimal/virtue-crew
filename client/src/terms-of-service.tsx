import { Link, useLocation } from 'react-router-dom';
import { privacyEmail } from './public-information';
import { Intro } from './ui';

export function TermsOfService() {
  const { state } = useLocation();
  return (
    <article>
      <Intro title="Terms of Service"
        summary="These terms describe the responsibilities we share when using Virtue Crew, a volunteer-run peer recovery community." />
      <div className="space-y-6">
        <p className="text-muted">Last updated December 4, 2026</p>
        <section className="space-y-2">
          <h2 className="text-primary">Using Virtue Crew</h2>
          <p>Virtue Crew is a free, independent, invite-only online community for people in recovery. It is not affiliated with or endorsed by Virtue Recovery Center. By using the service, you agree to these Terms of Service. If you do not agree, stop using Virtue Crew.</p>
        </section>
        <section className="space-y-2">
          <h2 className="text-primary">Your account</h2>
          <p>Use only an account you are authorized to use. Keep your sign-in credentials secure, do not impersonate another person or access an account or part of the service without permission, and take responsibility for activity through your account. Contact a crew administrator if you think someone else has accessed it.</p>
        </section>
        <section className="space-y-2">
          <h2 className="text-primary">Respect the community</h2>
          <p>Follow the Crew Code and respect other members’ boundaries and privacy. Do not harass or discriminate against people, engage in solicitation, promote substance use, or post unlawful content. Do not interfere with the service’s security or operation. Share only content you have the right or permission to share.</p>
          <p>Do not disclose another member’s participation, contact details, messages, or other information from Virtue Crew, or share screenshots of it, without their permission. Members are expected to treat shared information with care, but we cannot guarantee that others will keep it confidential or prevent them from copying it.</p>
        </section>
        <section className="space-y-2">
          <h2 className="text-primary">Peer support, not professional care</h2>
          <p>Virtue Crew is a peer community, not a medical provider, treatment program, or emergency service. Members’ experiences and suggestions are personal and are not professional medical advice. The service is not continuously monitored. If you or someone else is in immediate danger, contact local emergency services.</p>
        </section>
        <section className="space-y-2">
          <h2 className="text-primary">Your content</h2>
          <p>You retain your rights to what you post. You give Virtue Crew only the limited permission needed to store, process, and display that content to operate the service and its features, according to your privacy and sharing settings. This permission does not transfer ownership of your content. The MIT License applies to the software, not members’ content.</p>
        </section>
        <section className="space-y-2">
          <h2 className="text-primary">Privacy and deletion</h2>
          <p>Our <Link to="/privacy" state={state} className="text-link">Privacy Policy</Link> explains what information the service handles, how sharing works, and how long certain records may remain. Deleting an account removes data described in that policy from the live database, but reports, activity records, or backups may remain for the periods described there. Deletion cannot remove copies others already made. See <Link to="/account-deletion" state={state} className="text-link">Account deletion</Link> for instructions.</p>
        </section>
        <section className="space-y-2">
          <h2 className="text-primary">Meetups and third-party services</h2>
          <p>Members choose and organize meetups, including virtual meetups using third-party video services. Use your own judgment when deciding whether to attend, what to share, and whether to rely on information from another member. We do not guarantee members’ conduct or the safety of a meetup, and do not endorse members’ advice. Virtual meetups may depend on third-party services and their terms and privacy practices.</p>
          <p>Share photos related to the meetup only when you have permission to share them and everyone identifiable agrees to sharing with all active crew members, including future members and people who didn’t attend.</p>
        </section>
        <section className="space-y-2">
          <h2 className="text-primary">Keeping the service safe</h2>
          <p>Crew administrators may remove content or restrict or deactivate access when needed to address violations, abuse, or protect the service and community. You can use the reporting and contact options provided in Virtue Crew, leave the community, or request account deletion using the instructions above.</p>
        </section>
        <section className="space-y-2">
          <h2 className="text-primary">Availability and limits</h2>
          <p>Virtue Crew is operated by volunteers and provided as-is and as-available. Interruptions, errors, or loss of access may occur. To the extent permitted by law, we make no guarantee that the service will be uninterrupted or error-free. These terms do not exclude any right or liability that the law does not allow to be excluded.</p>
        </section>
        <section className="space-y-2">
          <h2 className="text-primary">Changes and questions</h2>
          <p>We may update these terms as the service changes. We will publish the updated terms here with a revised date. Continuing to use Virtue Crew after an update means you accept the revised terms. If you have a question, contact the crew administrators at <a className="text-link" href={`mailto:${privacyEmail}`}>{privacyEmail}</a>.</p>
        </section>
      </div>
    </article>
  );
}
