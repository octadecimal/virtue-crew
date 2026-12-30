import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { activityIdeasPath, meetupHistoryPath } from './activity-ideas';
import { myRemindersPath } from './connection-reminders';

function HelpLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link className="text-link" to={to}>{children}</Link>;
}

export const topics: { id: string; title: string; questions: [id: string, question: string, answer: ReactNode][] }[] = [
  {
    id: 'getting-started', title: 'Getting Started', questions: [
      ['home', 'What can I do from Home?', <>
        Open <HelpLink to="/">Home</HelpLink> from the navigation, or select the Virtue Crew logo. The first card shows what matters most: a meetup you said Yes or Maybe to
        that is under way or starts within 24 hours, otherwise the soonest one that needs your reply, then the soonest one you’re going to, then one still finding a time. You can reply with
        Yes, Maybe, or No right there. Below it are shortcuts to post a quick invite, plan a meetup, or <strong>Call Someone</strong> who’s free now, followed by <strong>Your Meetups</strong>,
        private reminders, and recent crew activity. On a wide screen, members available to call are listed beside your meetups.
      </>],
      ['update-profile', 'How do I update my profile?', <>
        Select your photo (at the top, or at the bottom left on a computer) to open <HelpLink to="/profile">your Profile</HelpLink>, then choose <HelpLink to="/profile#about">About You</HelpLink>. You can change your display name,
        add an optional photo and bio, or update your meetup areas and time zone. Select <strong>Save changes</strong> when you’re done.
      </>],
      ['install-app', 'How do I install Virtue Crew from my browser?', <>
        <p>On iPhone or iPad, open Virtue Crew in Safari, tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>.
          Leave <strong>Open as Web App</strong> on if offered, then tap <strong>Add</strong>.</p>
        <p>On Android Chrome, open the three-dot menu and look for <strong>Install and create shortcut</strong> or <strong>Add to Home Screen</strong>.
          On desktop Chrome, use the install icon or look for <strong>Install page as app</strong> in the browser menu.
          Open Virtue Crew from its new icon, then set up <HelpLink to="/profile#notifications">notifications</HelpLink> separately on this device.</p>
        <p>The app’s icon changed in version 2.1. An app you already installed can keep the old one for a while. In Chrome, check the installed app’s three-dot menu for an update.
          To get the new icon yourself, remove the app and install it again. You may need to sign in and turn on notifications again.</p>
      </>],
      ['enable-notifications', 'How do I turn on notifications?', <>
        Open <HelpLink to="/profile#notifications">Profile → Notifications</HelpLink> on the device where you want alerts.
        Choose <strong>Turn On the Essentials</strong> for messages to you, meetup plans, and reminders, or turn on the categories you want and allow notifications if prompted. Set this up separately for each browser or Android app you use. On iPhone or iPad, open the installed Home Screen icon first.
      </>],
    ],
  },
  {
    id: 'meetups', title: 'Meetups', questions: [
      ['create-meetup', 'How do I create a meetup?', <>
        In <HelpLink to="/meetups">Meetups</HelpLink>, choose <HelpLink to="/meetups/new">Plan a Meetup</HelpLink>.
        Say what you’re doing, what day, and how long, then pick a suggested time or <strong>Pick another time</strong>.
        Under <strong>Where?</strong>, choose <strong>In Person</strong> or <strong>Virtual</strong> and add a place for an in-person meetup. Description, welcome note, and repeat are under <strong>More Details</strong>.
        The button at the bottom proposes the time you chose and invites replies.
      </>],
      ['meetup-rsvp', 'How do I join a meetup or change my reply?', <>
        Open the meetup from <HelpLink to="/meetups">Meetups</HelpLink> and select <strong>Yes</strong>, <strong>Maybe</strong>, or <strong>No</strong> when replies are open.
        You can change your answer there while the meetup still accepts replies. You can respond even if you have no saved free time.
      </>],
      ['propose-confirm-time', 'What’s the difference between proposing and confirming a time?', <>
        A proposed time is open for the crew to respond to. The organizer can review the replies under <strong>Who’s Coming</strong>, choose <strong>Propose another time</strong>,
        or select <strong>Confirm this time</strong> to set the plan. An RSVP alone doesn’t confirm the meetup.
      </>],
      ['meetup-calendar', 'How do I add a meetup to my calendar?', <>
        Open a confirmed meetup from <HelpLink to="/meetups">Meetups</HelpLink>. After you reply Yes or Maybe, or if you organize it, choose <strong>Calendar</strong>.
        Otherwise it’s in the <strong>⋯</strong> menu at the top. Choose <strong>Google</strong> or download the calendar file
        for Apple Calendar. Update your calendar copy manually if plans change.
      </>],
      ['join-virtual-meetup', 'How do I join a virtual meetup?', <>
        Sign in and open the confirmed virtual meetup from <HelpLink to="/meetups">Meetups</HelpLink>, then select <strong>Join video call</strong>. The call opens 15 minutes before the start
        and stays open until one hour after the scheduled end. Your calendar entry links back to the meetup page.
      </>],
      ['past-meetups', 'Where can I find past meetups?', <>
        <HelpLink to="/meetups">Meetups</HelpLink> shows the three most recent under <strong>Meetup History</strong>.
        Open the <HelpLink to={meetupHistoryPath}>History</HelpLink> tab to see them all, and select <strong>Show more</strong> for older ones.
      </>],
    ],
  },
  {
    id: 'making-plans', title: 'Making Plans', questions: [
      ['add-free-time', 'How do I add my free time?', <>
        Open <HelpLink to="/free-time">Free Time</HelpLink>. Use <strong>Usual Week</strong> for repeating hours or
        <strong> Specific Dates</strong> to add an opening on a particular date. Choose <strong>Save free time</strong> when you’re done.
        Your exact hours stay private and help suggest meetup times.
      </>],
      ['unavailable-time', 'How do I mark time when I’ll be unavailable?', <>
        In <HelpLink to="/free-time">Free Time</HelpLink>, go to <strong>One-time Exceptions</strong> and choose <strong>Add an Exception</strong>.
        Set the dates and times and select <strong>Save exception</strong>. It overrides your repeating hours and specific dates during that window.
      </>],
      ['time-zone', 'Which time zone does Virtue Crew use?', <>
        <HelpLink to="/free-time">Free Time</HelpLink> uses the time zone saved under <HelpLink to="/profile#about">Profile → About You</HelpLink>.
        New meetup planning defaults to the organizer’s saved zone, and meetup times display in your device’s time zone. The <strong>Time Zone</strong> list starts with the common United States zones by name, such as Pacific or Arizona.
        Changing your saved zone keeps your weekly clock times and the exact moments of your saved one-time openings and meetup proposals.
      </>],
      ['meetup-list', 'What do the labels on Meetups mean?', <>
        Each row in <HelpLink to="/meetups">Meetups</HelpLink> says where you stand: <strong>Reply needed</strong>, <strong>Going</strong>, <strong>Maybe</strong>,
        or <strong>Can’t make it</strong>. Before there is a time, it says <strong>Finding a time</strong> when your free time is counted,
        <strong> Add free time</strong> when it isn’t, or <strong>Pick a time</strong> if you’re organizing. Choose <strong>Reply Needed</strong> to
        see whether each time fits your schedule and answer Yes, Maybe, or No from the list.
      </>],
      ['anyone-free', 'What is Anyone Free?', <>
        Choose <strong>Anyone Free?</strong> on <HelpLink to="/">Home</HelpLink> or <HelpLink to="/meetups/anyone-free/new">Anyone Free?</HelpLink> in Meetups, under the list or beside it on a wide screen,
        to invite the crew to get together in the next 24 hours. In-person invites can include a location name, an address, or both.
        Choose a time and select <strong>Post invitation</strong>. See <HelpLink to="/help#interested-invite">how to respond to a quick invite</HelpLink>.
      </>],
      ['idea-interest', 'How do I show interest in an activity idea?', <>
        Browse <HelpLink to={activityIdeasPath}>Activity Ideas</HelpLink> and select <strong>I’m Interested</strong>. The count shows the crew’s interest;
        if it becomes a meetup, RSVP separately to the proposed time.
      </>],
      ['organize-idea', 'How do I organize a meetup from an idea?', <>
        Open an <HelpLink to={activityIdeasPath}>activity idea</HelpLink>, select <strong>I Can Organize</strong>, then <strong>Create Meetup from Idea</strong>.
      </>],
      ['interested-invite', 'How do I respond to a quick invite?', <>
        Open a quick invite in <HelpLink to="/meetups">Meetups</HelpLink> and choose <strong>I’m interested</strong> to let the organizer know and open the option to message them.
      </>],
      ['activity-idea', 'How do I float an activity idea before picking a date?', <>
        Choose <HelpLink to={activityIdeasPath + "/new"}>Suggest an Activity</HelpLink>.
        Add a title and optional description, then select <strong>Post Idea</strong>. Members can mark their interest, and a volunteer can offer to organize. If the idea becomes a meetup, open the meetup to reply to the proposed time.
      </>],
    ],
  },
  {
    id: 'staying-connected', title: 'Staying Connected', questions: [
      ['find-chat', 'Where are Crew Chat, Announcements, and direct messages?', <>
        <HelpLink to="/chat">Chat</HelpLink> contains Crew Chat, <HelpLink to="/chat/announcements">Announcements</HelpLink>, and your direct conversations.
        Crew Chat is for the group, and the Operator writes announcements. See <HelpLink to="/help#private-message">how to start a private conversation</HelpLink>.
        A green dot on a member’s photo means they’re free to call now. The header above a direct message then has a call button if they share a phone number with you.
        On a very wide screen, a panel beside the messages shows who is free to call and your next meetups, or the person you’re messaging.
        Messages sent close together share one name and time; point at a message to see its full date and when it was edited or deleted.
        Select a member’s name or photo to see their profile. In a direct message, select their photo or <strong>View Profile</strong> in the header.
        When you scroll up, the round down arrow returns to the latest message. The number on it counts your new messages.
      </>],
      ['greet-chat', 'What can I say in Crew Chat?', <>
        Say hello in <HelpLink to="/chat">Crew Chat</HelpLink> and share an activity you’d enjoy doing with the crew.
      </>],
      ['message-actions', 'How do I react to, reply to, edit, or delete a message?', <>
        On a computer, point at the message in <HelpLink to="/chat">Chat</HelpLink> to add a reaction, reply, or open <strong>Message actions</strong> (the three dots).
        On a phone, press and hold the message. <strong>Edit</strong> and <strong>Delete</strong> are in <strong>Message actions</strong> on your own messages.
      </>],
      ['chat-photo-gestures', 'What can I do with a chat photo on mobile?', <>
        <p><strong>Tap once</strong> to open the full-size photo after a brief pause.</p>
        <p><strong>Double tap</strong> to add a heart reaction to the message. If you’ve already added a heart, it stays in place.</p>
        <p><strong>Press and hold</strong> to open <strong>Message actions</strong>, just like pressing and holding the message bubble.</p>
      </>],
      ['private-message', 'How do I start a private conversation?', <>
        On <HelpLink to="/crew">Crew</HelpLink>, select the message button beside a name. In Chat, select <strong>New Message</strong> and choose a member. You can also open their profile and choose <strong>Send Private Message</strong> when available.
      </>],
      ['close-chat', 'How do I close a direct message?', <>
        Open the conversation and choose <strong>Close chat</strong> (×) in the header. On a wide screen, you can also choose × beside the person’s name in <strong>Direct Messages</strong>.
        Closing a chat hides it from your list and keeps its messages. Open it again to see the history. A new message from either person returns it to the list.
        Confirming also clears your unsent draft.
      </>],
      ['chat-mention', 'How do I mention someone?', <>
        In Crew Chat or when writing an announcement, type <strong>@</strong> followed by part of the person’s name or handle.
        Select their suggestion, or highlight it with the arrow keys and press Tab or Enter. Enable <strong>Chat mentions</strong> in
        <HelpLink to="/profile#notifications"> Notifications</HelpLink> to receive mention alerts.
      </>],
      ['create-poll', 'How do I make a poll?', <>
        In <HelpLink to="/chat">a conversation</HelpLink> where you can post, open <strong>Chat actions</strong> (the plus in the message box) and select <strong>Create Poll</strong>.
        Enter a question and options, then create the poll. People can vote in the conversation, and you can close a poll you made to end voting.
      </>],
      ['available-to-call', 'How do I show when I’m available to call?', <>
        In <HelpLink to="/profile#privacy">Profile → Sharing and Privacy</HelpLink>, enable <strong>Show when I’m available to call</strong> and save.
        During your saved free time, <HelpLink to="/crew">Crew</HelpLink> lists you under <strong>Free to Call Now</strong> and your profile shows <strong>Available to call</strong>.
        Your exact hours stay private, and you choose who sees your phone number separately.
      </>],
      ['find-someone-to-call', 'How do I find someone to call?', <>
        <HelpLink to="/crew">Crew</HelpLink> starts with the members who are <strong>Free to Call Now</strong>. Select the phone button to call, or the message button to set up a call when they
        haven’t shared a number with you. Use the search to find a name, or <strong>Free to Call</strong> to show only those members.
        Select a row to open the profile, with any phone number and email they share.
      </>],
      ['connection-reminders', 'How do I set a reminder to check in with someone?', <>
        On their <HelpLink to="/crew">crew profile</HelpLink>, choose <strong>Remind me to connect</strong>, set a due date and time, and optionally add a note.
        Manage it under <HelpLink to={myRemindersPath}>Crew → My Reminders</HelpLink>. Only you can see your reminder and note.
        To receive an alert, enable <strong>Personal connection reminders</strong> under <HelpLink to="/profile#notifications">Notifications</HelpLink>.
      </>],
    ],
  },
  {
    id: 'privacy-and-safety', title: 'Privacy and Safety', questions: [
      ['profile-visibility', 'Who can see my profile and contact details?', <>
        Crew members can see your display name, profile photo, and bio. In <HelpLink to="/profile#privacy">Profile → Sharing and Privacy</HelpLink>, you can
        choose separately who sees your optional phone number and email. Read the <HelpLink to="/privacy">Privacy Policy</HelpLink> for more about what Virtue Crew stores and shares.
      </>],
      ['block-member', 'How do I block someone?', <>
        Open the member’s crew profile and choose <strong>Block</strong>. Blocking prevents new private messages between you and hides
        each other’s contact details and call availability. It removes selected contact sharing and connection reminders between you.
        Existing message history and posts in shared channels remain visible.
      </>],
      ['report-message', 'How do I report a message?', <>
        Open <strong>Message actions</strong> on a message and choose <strong>Report</strong>. You can include a reason, then select <strong>Submit Report</strong>.
        Crew admins receive a copy of the selected message and can see who reported it. Reporting a direct message shares only that message with admins.
      </>],
    ],
  },
  {
    id: 'troubleshooting', title: 'Troubleshooting', questions: [
      ['quiet-hours', 'How do I keep alerts quiet overnight?', <>
        In <HelpLink to="/profile#notifications">Notifications</HelpLink>, turn on at least one notification category. Under <strong>Notification Timing</strong>, enable Quiet Hours and set <strong>From</strong> and <strong>Until</strong>; changes save automatically.
        You can also choose <strong>Pause Notifications</strong>.
      </>],
      ['missing-notifications', 'Why am I missing notifications?', <>
        In <HelpLink to="/profile#notifications">Profile → Notifications</HelpLink>, check that the category is on, this device allows alerts,
        and Quiet Hours or a pause aren’t in effect. For chat alerts, also check whether the conversation is muted.
        On iPhone or iPad, open Virtue Crew from its Home Screen icon. If you’ve signed out, sign back in and check your settings on that device.
      </>],
      ['sign-in-and-invitations', 'What if I can’t sign in or my invitation doesn’t work?', <>
        Sign in with your username and password or the Google account you connected. If you lose access, ask a crew admin for a password reset link to recover your existing account.
        New members need an invitation. An invitation can be used once and expires after seven days.
      </>],
      ['connect-google', 'How do I connect Google to my existing account?', <>
        Sign in to Virtue Crew and open <HelpLink to="/profile#account">Profile → Account</HelpLink>. Enter your current password, choose your Google account,
        then select <strong>Connect Google</strong>. Your profile, crew history, and password sign-in stay with the same account.
      </>],
      ['more-help', 'Where can I get more help?', <>
        You can find this page in <HelpLink to="/profile">your Profile</HelpLink>, under <strong>Help and FAQ</strong>. Select your photo to get there: it is at the top, or at the bottom left on a computer.
        For a question about your account or crew access, contact a crew admin.
      </>],
    ],
  },
];
