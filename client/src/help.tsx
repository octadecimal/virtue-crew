import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { activityIdeasPath } from './activity-ideas';
import { myRemindersPath } from './connection-reminders';
import { Intro } from './ui';

function HelpLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link className="text-link" to={to}>{children}</Link>;
}

const topics: { id: string; title: string; questions: [string, ReactNode][] }[] = [
  {
    id: 'getting-started', title: 'Getting Started', questions: [
      ['What can I do from Home?', <>
        Select the Virtue Crew logo to return to <HelpLink to="/">Home</HelpLink>. You’ll find your next meetup or an invitation,
        recent crew activity, and shortcuts to post a quick invite, plan a meetup, or open Chat. Upcoming meetups, reminders, and unread messages appear when there’s something to show.
      </>],
      ['How do I update my profile?', <>
        Open <HelpLink to="/profile">Profile</HelpLink> and choose <strong>About you</strong>. You can change your display name,
        add an optional photo and bio, or update your meetup areas and time zone. Select <strong>Save changes</strong> when you’re done.
      </>],
      ['How do I install Virtue Crew from my browser?', <>
        <p>On iPhone or iPad, open Virtue Crew in Safari, tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>.
          Leave <strong>Open as Web App</strong> on if offered, then tap <strong>Add</strong>.</p>
        <p>On Android Chrome, open the three-dot menu and look for <strong>Install and create shortcut</strong> or <strong>Add to Home Screen</strong>.
          On desktop Chrome, use the install icon or look for <strong>Install page as app</strong> in the browser menu.
          Open Virtue Crew from its new icon.</p>
      </>],
      ['How do I turn on notifications?', <>
        Open <HelpLink to="/profile#notifications">Profile → Notifications</HelpLink> on the device where you want alerts.
        Turn on the categories you want and allow notifications if prompted. Set this up separately for each browser or Android app you use.
      </>],
    ],
  },
  {
    id: 'meetups', title: 'Meetups', questions: [
      ['How do I create a meetup?', <>
        In <HelpLink to="/meetups">Meetups</HelpLink>, choose <HelpLink to="/meetups/new">Organize</HelpLink>.
        Enter the details, choose <strong>In Person</strong> or <strong>Virtual</strong>, and set your dates and duration.
        Pick a suggested time or use <strong>Choose a time</strong> to check an exact start, then propose it to invite replies.
      </>],
      ['How do I join a meetup or change my reply?', <>
        Open the meetup from <HelpLink to="/meetups">Meetups</HelpLink> and select <strong>Yes</strong>, <strong>Maybe</strong>, or <strong>No</strong> when replies are open.
        You can change your answer there while the meetup still accepts replies. You can respond even if you have no saved free time.
      </>],
      ['What’s the difference between proposing and confirming a time?', <>
        A proposed time is open for the crew to respond to. The organizer can review the replies, choose <strong>Propose another time</strong>,
        or select <strong>Confirm this time</strong> to set the plan. An RSVP alone doesn’t confirm the meetup.
      </>],
      ['How do I add a meetup to my calendar?', <>
        Open a confirmed meetup and expand <strong>Add to calendar</strong>. Choose <strong>Add to Google Calendar</strong> or download the calendar file
        for Apple Calendar. Update your calendar copy manually if plans change.
      </>],
      ['How do I join a virtual meetup?', <>
        Sign in and open the confirmed virtual meetup, then select <strong>Join video call</strong>. The call opens 15 minutes before the start
        and stays open until one hour after the scheduled end. Your calendar entry links back to the meetup page.
      </>],
    ],
  },
  {
    id: 'making-plans', title: 'Making Plans', questions: [
      ['How do I add my free time?', <>
        Open <HelpLink to="/free-time">My Free Time</HelpLink>. Use <strong>Usual Week</strong> for repeating hours or
        <strong> Specific Dates</strong> to add an opening on a particular date. Choose <strong>Save free time</strong> when you’re done.
        Your exact hours stay private and help suggest meetup times.
      </>],
      ['How do I mark time when I’ll be unavailable?', <>
        In <HelpLink to="/free-time">My Free Time</HelpLink>, go to <strong>One-time Exceptions</strong> and choose <strong>Add an Exception</strong>.
        Set the dates and times and save the exception. It overrides your repeating hours and specific dates during that window.
      </>],
      ['Which time zone does Virtue Crew use?', <>
        <HelpLink to="/free-time">My Free Time</HelpLink> uses the time zone saved under <HelpLink to="/profile">Profile → About you</HelpLink>.
        New meetup planning defaults to the organizer’s saved zone, and meetup times display in your device’s time zone.
        Changing your saved zone keeps your weekly clock times and the exact moments of your saved one-time openings and meetup proposals.
      </>],
      ['What is Anyone Free?', <>
        Choose <strong>Anyone free?</strong> on <HelpLink to="/">Home</HelpLink> or <HelpLink to="/meetups/anyone-free/new">Quick invite</HelpLink> in Meetups
        to invite the crew to get together in the next 24 hours. Open an existing quick invite and select <strong>I’m interested</strong> to let the organizer know
        and see the option to message them.
      </>],
      ['How do I float an activity idea before picking a date?', <>
        Open <HelpLink to={activityIdeasPath}>Activity Ideas</HelpLink> and choose <strong>Suggest an Activity</strong>.
        Members can mark their interest, and a volunteer can offer to organize. If the idea becomes a meetup, open the meetup to reply to the proposed time.
      </>],
    ],
  },
  {
    id: 'staying-connected', title: 'Staying Connected', questions: [
      ['Where are Crew Chat, Announcements, and direct messages?', <>
        <HelpLink to="/chat">Chat</HelpLink> contains Crew Chat, <HelpLink to="/chat/announcements">Announcements</HelpLink>, and your direct conversations.
        Crew Chat is for the group, and crew admins write announcements. To start a private conversation, open someone’s
        <HelpLink to="/crew"> crew profile</HelpLink> and choose <strong>Send Private Message</strong> when available.
      </>],
      ['How do I mention someone?', <>
        In Crew Chat or when writing an announcement, type <strong>@</strong> followed by part of the person’s name or handle.
        Select their suggestion, or highlight it with the arrow keys and press Tab or Enter. Enable <strong>Chat mentions</strong> in
        <HelpLink to="/profile#notifications"> Notifications</HelpLink> to receive mention alerts.
      </>],
      ['How do I make a poll?', <>
        In a conversation where you can post, open <strong>Chat actions</strong> (the plus button) and select <strong>Create Poll</strong>.
        Enter a question and options, then create the poll. People can vote in the conversation, and you can close a poll you made to end voting.
      </>],
      ['How do I show when I’m available to call?', <>
        In <HelpLink to="/profile#privacy">Profile → Privacy</HelpLink>, enable <strong>Show when I’m available to call</strong> and save.
        The crew can see an <strong>Available to call</strong> badge during your saved free time. Your exact hours stay private, and you choose who sees your phone number separately.
      </>],
      ['How do I set a reminder to check in with someone?', <>
        On their crew profile, choose <strong>Remind me to connect</strong>, set a due date and time, and optionally add a note.
        Manage it under <HelpLink to={myRemindersPath}>Crew → My Reminders</HelpLink>. Only you can see your reminder and note.
        To receive an alert, enable <strong>Personal connection reminders</strong> under <HelpLink to="/profile#notifications">Notifications</HelpLink>.
      </>],
    ],
  },
  {
    id: 'privacy-and-safety', title: 'Privacy and Safety', questions: [
      ['Who can see my profile and contact details?', <>
        Crew members can see your display name, profile photo, and bio. In <HelpLink to="/profile#privacy">Profile → Privacy</HelpLink>, you can
        choose separately who sees your optional phone number and email. Read the <HelpLink to="/privacy">Privacy Policy</HelpLink> for more about what Virtue Crew stores and shares.
      </>],
      ['How do I block someone?', <>
        Open the member’s crew profile and choose <strong>Block</strong>. Blocking prevents new private messages between you and hides
        each other’s contact details and call availability. It removes selected contact sharing and connection reminders between you.
        Existing message history and posts in shared channels remain visible.
      </>],
      ['How do I report a message?', <>
        Open <strong>Message actions</strong> on a message and choose <strong>Report</strong>. You can include a reason, then select <strong>Submit Report</strong>.
        Crew admins receive a copy of the selected message and can see who reported it. Reporting a direct message shares only that message with admins.
      </>],
    ],
  },
  {
    id: 'troubleshooting', title: 'Troubleshooting', questions: [
      ['Why am I missing notifications?', <>
        In <HelpLink to="/profile#notifications">Profile → Notifications</HelpLink>, check that the category is on, this device allows alerts,
        and Quiet Hours or a pause aren’t in effect. For chat alerts, also check whether the conversation is muted.
        On iPhone or iPad, open Virtue Crew from its Home Screen icon. If you’ve signed out, sign back in and check your settings on that device.
      </>],
      ['What if I can’t sign in or my invitation doesn’t work?', <>
        Ask a crew admin for a password reset link or a new invitation. An invitation can be used once and expires after seven days.
        Sign in with the username you chose when you registered.
      </>],
      ['Where can I get more help?', <>
        You can return here anytime from <HelpLink to="/profile#account">Profile → Account</HelpLink> or from
        <HelpLink to="/crew/about"> About Virtue Crew</HelpLink>. For a question about your account or crew access, contact a crew admin.
      </>],
    ],
  },
];

export function Help() {
  return <>
    <Intro title="Help & FAQ" summary="Find answers about your account, making plans, and staying in touch with the crew." />
    <nav aria-label="Help topics" className="mb-6 flex flex-wrap gap-2">
      {topics.map(({ id, title }) => <Link key={id} to={{ hash: '#' + id }} className="button quiet">{title}</Link>)}
    </nav>
    <div className="grid gap-4">
      {topics.map(({ id, title, questions }) => (
        <section className="panel" key={id} aria-labelledby={id}>
          <h2 id={id} tabIndex={-1} className="mb-1 scroll-mt-4">{title}</h2>
          <div className="divide-y divide-border">
            {questions.map(([question, answer]) => (
              <details key={question}>
                <summary className="cursor-pointer rounded-sm py-3 font-semibold hover:text-primary">{question}</summary>
                <div className="space-y-2 pb-3 text-sm leading-relaxed text-muted">{answer}</div>
              </details>
            ))}
          </div>
        </section>
      ))}
    </div>
  </>;
}
