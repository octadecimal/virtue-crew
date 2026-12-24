import { Link, useLocation } from 'react-router-dom';
import { privacyEmail } from './public-information';
import { Intro } from './ui';

export function PrivacyPolicy() {
  const { state } = useLocation();
  return (
    <article>
      <Intro title="Privacy policy"
        summary="Crew members can see that you’re part of Virtue Crew. Please ask before sharing another member’s participation or anything they share here." />
      <div className="space-y-6">
        <p>Virtue Crew is free and open source under the MIT License. You can <a className="text-link" href="https://github.com/octadecimal/virtue-crew">review the source code on GitHub</a>. Contributions are welcome.</p>
        <section className="space-y-2">
          <h2 className="text-primary">Community privacy</h2>
          <p>What’s said in the crew stays in the crew. That goes for who’s here, too. Before you tell anyone outside the crew that you saw a member here or at a meetup, ask that member’s permission.</p>
          <p>Your own story is yours to share. Before repeating someone else’s words, forwarding a message, sharing a screenshot, or passing along a phone number, ask the person first. That care applies in direct messages, Crew Chat, and Announcements.</p>
        </section>
        <section className="space-y-4">
          <div className="space-y-2">
            <h2 className="text-primary">Data privacy</h2>
            <p>Virtue Crew is an independent, invite-only community. The app stores your data in a database on its server.</p>
            <p>Invitation links can be used once and expire after seven days. Administrators can see the name entered for an invite, who created it, when it expires, its status, and which account used it.</p>
          </div>
          <div className="space-y-1">
            <h3>Your account</h3>
            <p>We store your username and, if you set a password, its hash. A session cookie keeps you signed in. We temporarily count sign-in attempts by IP address to limit repeated attempts. Administrators can see your username, display name, account status, and when you last opened or interacted with the app.</p>
            <p>Google sign-in is optional. You can keep using your existing username and password. If you choose Google, it sends us an ID token containing your Google account identifier and potentially your email address, name, and profile photo URL. We verify the token and retain only the Google account identifier from those profile fields to recognize your sign-in and confirm account deletion if you only use Google. We discard the token after verification and do not copy your Google email, name, or photo into your Virtue Crew profile. Your profile details and sharing preferences stay as you set them.</p>
            <p>On the web, loading the Google sign-in button contacts Google, even if you do not select it. Google receives connection information such as your IP address, browser information, and the site’s origin. If you choose Google sign-in, Google also knows you are signing in to Virtue Crew. This sign-in integration does not send your crew messages, meetup details, or Virtue Crew profile to Google, and does not request access to your Gmail, contacts, or Google Drive. Google handles information it receives under its <a className="text-link" href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">privacy policy</a>.</p>
          </div>
          <div className="space-y-1">
            <h3>Account activity log</h3>
            <p>The main reason we keep this log is to help prevent abuse. If someone reports impersonation, crew administrators can check which account used a display name, even if the name has since changed.</p>
            <p>Only crew administrators can review the last 90 days of account activity and search by current or former display name. The log records account creation, display name and profile photo changes, changes to admin access and account status, and when an admin removes another member’s Crew Chat message, announcement, meetup, or meetup photo.</p>
            <p>Entries contain the time, event type, and account ID. Account creation and name changes include the applicable display names. Admin actions include the admin’s account ID, and moderation actions can include a reason category. The log excludes message text, meetup details, photos, contact details, and sign-in or session data.</p>
          </div>
          <div className="space-y-1">
            <h3>Your profile</h3>
            <p>Crew members can see your display name, profile photo, and About Me. They can mention you using a public handle based on your display name. That handle stays the same if you change your display name. When you first finish setup, the app automatically announces your display name in Crew Chat. You can’t delete that notice from chat.</p>
            <p>Your phone number and email address are optional. You can keep either one private, share it with selected members, or share it with the whole crew. You choose the audience for each one separately.</p>
            <p>Your sobriety date is optional. If you save a date, you can choose separately whether to show it on your crew profile and whether to celebrate milestones in Crew Chat. Celebrations mention you and share your milestone duration on the day it occurs, which can help others infer your date. Turning celebrations off or clearing the date stops future posts. Existing celebrations stay in chat unless removed.</p>
          </div>
          <div className="space-y-1">
            <h3>Free time and meetups</h3>
            <p>Other members can’t view your saved schedule or preferred meetup areas. For each meetup, members can see how many people have free time in its date range. We use overlapping free time to suggest times to the organizer, who can see how many people are free at each one. In a small crew, those counts may reveal when someone is free. If you turn on call availability, other members see an Available to call badge during your saved free time.</p>
            <p>Crew members can see meetup details, including the organizer’s display name and any location name and address. You can see your own RSVP. The organizer can see the totals for each response. Crew members can see who can attend, might attend, or can’t attend, including any reply from the organizer. Your name appears in these response lists by default. Turn off “Show my name in meetup response lists” in Profile Privacy to appear as “Crew member” instead. The organizer’s name still appears in the meetup details.</p>
          </div>
          <div className="space-y-1">
            <h3>Meetup photos</h3>
            <p>Organizers and crew administrators can open or close uploads for a meetup. All active, signed-in crew members can view shared photos, including members who didn’t attend and people who join later. Closing uploads leaves the photos visible. Blocks and RSVP name privacy leave photos and the uploader’s display name visible.</p>
            <p>Share a meetup photo only if you have permission and everyone identifiable in it has agreed to this audience. We resize and re-encode photos and strip embedded metadata, including GPS data. A photo can still reveal places or people visible in the image.</p>
            <p>Uploaders and crew administrators can remove photos. Removing photos clears their live image data. The app keeps an upload identifier and fingerprint to prevent accidental duplicate uploads until the meetup or uploader account is deleted. Members can ask the uploader or an administrator for removal or report a photo. If you aren’t a member, you can <a className="text-link" href={`mailto:${privacyEmail}`}>email the crew administrators to request photo removal</a>.</p>
            <p>A report gives crew administrators a copy of the photo, the meetup title, the uploader’s and reporter’s names, when the photo was uploaded and reported, and any reason entered. The copy is kept for 90 days after the report even if the photo, meetup, or an account is deleted.</p>
          </div>
          <div className="space-y-1">
            <h3>Video meetups</h3>
            <p>Virtual meetups use Daily for video calls. When you join, we send Daily your crew display name and whether you are the organizer so it can provide host controls. You do not need to link a separate account. Daily processes the call and connection information under its <a className="text-link" href="https://www.daily.co/privacy">privacy policy</a>.</p>
          </div>
          <div className="space-y-1">
            <h3>Chat</h3>
            <p>The app stores messages with the sender and time. Crew Chat and Announcements are visible to active, signed-in members, who can react in both channels. Only the Operator can post announcements or edit their own announcements. Direct message history is available to the two people in the conversation while both accounts are active. You can edit your own Crew Chat and direct messages and delete your own messages in any conversation.</p>
            <p>A block prevents both members from sending or editing private messages, adding private reactions, and seeing each other’s contact details or call availability. It removes any selected contact sharing between the two members. Contact details shared with Everyone become visible again when neither person has a block in place. Chat history, Crew Chat posts, and Announcements stay visible.</p>
            <p>When you submit a message report, crew administrators receive a copy of that one message’s text and attached photo, the sender’s name and time sent, your name, and any reason you enter. The report leaves out quoted messages and the rest of the conversation. Reports expire 90 days after submission, even if the message or an account is deleted.</p>
            <p>Administrators can delete another member’s message in Crew Chat, Announcements, or a direct conversation they’re part of. Deleting a message clears its text and leaves a notice showing who deleted it. If an administrator deletes someone else’s Crew Chat message or announcement, the administrator’s name can stay on that notice after their account is deleted.</p>
          </div>
          <div className="space-y-1">
            <h3>Notifications</h3>
            <p>Notifications are optional and turned on separately for each device. When you turn them on and allow browser notifications, we store the browser’s push address, subscription keys, your choices, and the device’s time zone with your sign-in session. Device choices include notification categories, any Quiet Hours or pause you set, and your two daily check-in times. Turning off every notification category removes the registration and resets its timing. Your browser’s push service delivers encrypted alerts to the device, even when Virtue Crew is closed.</p>
            <p>You can choose alerts for direct messages, Crew Chat activity, Announcements, chat mentions and reactions, meetup invitations, proposed times, confirmations and changes (including cancellations), RSVP activity for meetups you organize, reminders an hour before a meetup, and daily check-ins. A mention alert tells you that you were mentioned and leaves out the sender’s name and message text. Meetup alerts can show the meetup title, time, location name, and address. Depending on your device settings, someone looking at your lock screen or using a shared device could see an alert and learn you’re part of Virtue Crew.</p>
            <p>Muting a conversation stops its push alerts on your devices, including mentions and reactions. The conversation and unread messages stay available. A block also stops targeted mention and reaction alerts between the two members. Ordinary Crew Chat and Announcements alerts can still arrive. Alerts already sent to the push service cannot be recalled.</p>
            <p>On Android, Virtue Crew uses Google’s Firebase Cloud Messaging to deliver notifications. When you enable notifications, we associate a device registration token, your choices, and the device’s time zone with your sign-in session. Android notifications show a generic alert and open the corresponding screen after your session is verified.</p>
            <p>Change your choices under Notifications in Profile. You can also block alerts in your browser or device settings.</p>
          </div>
          <div className="space-y-1">
            <h3>Calendar sharing</h3>
            <p>When you choose Add to Google Calendar, the meetup title, time, location name and address, and meetup link are sent to Google. The calendar download includes those same details. If you add the event to a shared calendar, anyone with access to that calendar may be able to see those details. Opening the meetup link still requires a Virtue Crew account.</p>
          </div>
          <div className="space-y-1">
            <h3>Deactivation and deletion</h3>
            <p>Contact a crew administrator if you have a privacy concern or want to deactivate your account. You can permanently delete your own account from Profile using your current password or by verifying your connected Google account if you only use Google. Operator-managed accounts must be handled by the operator. Deactivation signs you out, blocks sign-in, and hides your profile from the crew. Your data stays in the app, and your Crew Chat messages, announcements, and meetup photos can still be seen.</p>
            <p>You or the crew’s operator can permanently delete your account. This removes its profile, availability, RSVPs, sessions, push data, access links tied to the account, and your Crew Chat messages, announcements, and meetup photo uploads from the live database. It deletes entire direct conversations with you, including the other person’s messages, for both people. It also removes meetups you organized, including everyone’s RSVPs and photos for those meetups.</p>
            <p>Recent activity log entries, including display names they already recorded and the deletion itself, remain until each entry’s 90-day retention period ends. Submitted reports and their evidence also stay available to crew administrators until 90 days after submission.</p>
            <p>See <Link to="/account-deletion" state={state} className="text-link">how to delete your account</Link> if you can’t sign in or want more details.</p>
          </div>
          <div className="space-y-1">
            <h3>Backups</h3>
            <p>We back up the app hourly and store the backups in private Google Cloud storage with restricted access. We use them to recover the app after a failure and to test that recovery works.</p>
            <p>Backups may still contain data deleted from the app. We schedule each backup for deletion after 30 days. Google Cloud keeps deleted backups recoverable for another seven days. Processing delays can extend how long the data remains in backup storage.</p>
          </div>
        </section>
        <section className="space-y-2">
          <h2 className="text-primary">Privacy limitations</h2>
          <p>Invites limit who can join. Members can still copy or share what they see. Changing your settings or deleting your account cannot recall screenshots, messages, or other copies someone already saved.</p>
          <p>Direct messages are not end-to-end encrypted. Someone with access to the app’s database can read them.</p>
        </section>
        <p>If you’re unsure about sharing something, you’re welcome to leave it out. You can still be part of the crew.</p>
        <section className="space-y-2">
          <h2 className="text-primary">Privacy contact</h2>
          <p>For privacy questions about Virtue Crew, email <a className="text-link" href={`mailto:${privacyEmail}`}>{privacyEmail}</a>.</p>
        </section>
      </div>
    </article>
  );
}
