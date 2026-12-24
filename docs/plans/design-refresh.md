# Design refresh

**Status:** proposed

Proposed on Dec 23, 2026, from a design and UX review of the app at `5eb5d8e`.
Nothing here is authorized yet.

[Planning index](../plans.md)

**Goal** Members can read the app comfortably, see what needs them, and reach
someone to call within a moment of opening it, on a phone or a desktop.

## Why

The review used the demo crew at 390×844 and 1440×900, as a returning admin
and as a new member. It found:

- Phone body text renders at 12.25px and tab labels at 10px.
- Home, the Meetups page, and the meetups list each named a different "next
  meetup" for the same member at the same moment.
- An in-person meetup with no place says so on Home, but its own page says
  nothing about where.
- The Crew list is 3,546px tall on a phone. The two members who could take a
  call started about 1,430px down.
- A new member is asked about notifications three times on the first day.
- With no saved free time, planning a meetup ends at a message with no next
  step.
- Home and Help are missing from the main navigation.
- At 1440px wide, a 1.5× zoom leaves room for about 1.5 activity items on Home.

The evidence comes from desktop Chromium. It does not cover real devices, push
delivery, Google sign-in, virtual meetups, direct messages, announcements,
roundup cards, or screen readers. Slices that touch those check them.

## Decisions

1. The refresh follows the direction of the first five mockups: 16px phone
   body text, status chips and date blocks on meetup rows, When and Where on
   the meetup page, members available to call first on Crew with compact rows,
   and a two-column desktop Home with a side rail (user, Dec 23, 2026).
2. The palette and tokens in `client/tailwind.config.ts`, the system font, the
   dark theme, and the warm tone of voice stay (user, Dec 23, 2026).

## Proposed choices

These are not confirmed. Each becomes a numbered decision when the user
confirms it.

- **P1. Five destinations.** Home, Meetups, Chat, Crew, and Free Time. Profile
  opens from the avatar in the header, and holds Help, About, What's New, and
  Admin.
- **P2. What Home shows first.** (a) A meetup you answered Yes or Maybe to that
  is under way or starts within 24 hours. Otherwise (b) the soonest meetup that
  needs your reply. Otherwise (c) the soonest one you answered Yes or Maybe to.
  Otherwise (d) the soonest one still finding a time. The mockup rule was (b)
  then (c). Step (a) is added so an invitation for next month cannot hide
  tonight's plan or its video call button.
- **P3. Reply from Home,** with Yes, Maybe, and No on that first card.
- **P4. "Call Someone" replaces "Open chat"** in Home's quick actions. Chat
  stays one tap away in the navigation, with its unread count.
- **P5. No hours on Crew or Home.** The first mockups showed "Free until 6:00
  PM" and "Free Sat mornings". The server has those hours but sends other
  members only whether someone is available now, and the app tells members that
  their exact hours stay private. The refresh keeps that promise.
- **P6. "No reply" is a count without names.** Today only the organizer sees
  that count. Everyone would see the number, and nobody would see who.
- **P7. The desktop zoom goes away** once text is larger and the side rail
  exists. Body text is 16px at every width.
- **P8. Setup and notifications.** Setup has eight steps instead of nine, one
  "essentials" choice for notifications, and no prompt for a week after setup.

## Working rules for every slice

- Keep what the mockups leave out. They show the usual case, not every state.
  Quick invites, activity ideas, series, meetup history, updates to your
  meetups, private reminders, photos, welcome help, feedback, and the daily tip
  all stay reachable unless a slice says otherwise.
- Every existing URL keeps working, including `/help`, `/admin/*`,
  `/crew/about`, `/profile#notifications`, and `/profile#privacy`. Sent
  notifications and chat messages contain them.
- API changes only add fields or values. Installed Android apps carry an older
  client and must keep working against the new server.
- Headings, navigation labels, and buttons use title case, as
  `docs/operations.md` asks. A slice that changes what members see updates that
  guide and `client/src/help-content.tsx`.
- Save confirmations use the shared `SaveToast`. Pending work shows a spinner
  in place without moving the layout.
- Touch targets stay at least 44px, contrast at least 4.5:1, and focus rings,
  the skip link, pressed states, and reduced motion keep working.
- Each slice checks its screens at 320, 390, 768, and 1440px wide, and with the
  browser's text size at 200%.
- `e2e/crew.spec.ts` finds many controls by label. A slice that renames or moves
  a control updates the journeys that use it in the same pull request.

## Slices

| Can start | Slices | Why |
| --- | --- | --- |
| Right away | 1, 3, 9 | They need nothing new |
| After 1 | 2, 7, 8, 10, 11 | Their layouts are designed and checked at the new text size |
| After 1 and 3 | 4 | It uses the new sizes and the shared date helpers |
| After 4 | 5, 6 | They use its row, chip, and free-time field |
| After 1 and 2 | 12 | It lays out the five destinations at the new size |

Shared files that several slices edit: `client/src/styles.css`,
`client/src/meetups.tsx` (4, 6, 11), `client/src/setup.tsx` (9, 10),
`client/src/main.tsx` (2, 7, 10, 12), and `e2e/crew.spec.ts`. Slice 7 moves the
Crew directory out of `main.tsx` into its own file, and slice 2 leaves that
component alone.

### Slice 1: Readable text

- **Status:** proposed

**Outcome** Phone body text is 16px, secondary text 14px, and nothing is
smaller than 12px. Desktop text keeps its current size.

**Changes for members** Text across the app is noticeably larger on phones.

The slice covers:

- The root font size goes from 14px to 16px, and `--shell-zoom` from 1.5 to
  1.3125, so text sized in `rem` renders the same on desktop as before.
- Body copy, message text, row titles, and form controls use 16px. Hints,
  times, and secondary lines use 14px. Tab labels, chips, and badges use 12px.
- The hard-coded sizes below 12px in `styles.css` and in `text-[…px]` classes
  move to that scale. Sizes set in `px` do not follow the root size, so check
  them on desktop, where the lower zoom would shrink them.
- Fixed heights that hold text grow with it: the tab bar and the offsets that
  assume it is 61px tall, the topbar, dialogs, the setup shell, and the chat
  viewport.

**Verify** Measured sizes on Home, Meetups, a meetup, Crew, Chat, Free Time,
Profile, setup, and sign-in at 390px, with nothing under 12px. At 1440px, body
text, headings, and controls measure within 1px of the previous build. Nothing
is cut off at 320px or at 200% text size. Chat keeps its scroll position and
composer above the on-screen keyboard. `npm test`, the build, and the journeys
that assert sizes or positions pass.

### Slice 2: Five destinations and a Profile home

- **Status:** proposed
- **Depends on:** Slice 1

**Outcome** The same five destinations appear on every screen, and everything
about the member and the app lives behind their avatar (P1).

**Changes for members** Home is now a tab. Profile, Help, About, and Admin open
from the avatar at the top. The version and the tagline leave the header.

The slice covers:

- Phone tabs and the desktop navigation show Home, Meetups, Chat, Crew, and
  Free Time, with the unread count on Chat. "My Free Time" becomes "Free Time"
  everywhere, including the page title, Help, and reminders.
- The header shows the logo and the member's avatar, labelled "Your Profile".
  On `/profile`, `/help`, `/crew/about`, `/setup` links, and `/admin/*` the
  avatar is marked current and no tab is.
- `/profile` becomes a list: About You, Sharing and Privacy, Notifications,
  Account, then Help and FAQ, About and the Crew Code, What's New with the
  version, and Sign Out. Admins also see Admin.
- Each existing Profile section opens as its own page from the list and has a
  way back. The hash links open their section directly. The section now shown
  at `/profile` gets the hash `#about`.
- Unsaved changes still stop a member from leaving a section, now including the
  way back to the list and the browser's Back button.
- Crew keeps The Crew and My Reminders. Help and About leave its sub-navigation.
- Admin keeps its own sections and stays hidden from members who are not admins.
  Server checks do not change.
- Setup's Close button still leads somewhere sensible, and its "Help & FAQ is
  in Profile → Account" text matches the new place.

**Verify** Keyboard and screen reader names for the tabs and avatar. Every old
URL opens the right content, and a notification link to
`/profile#notifications` opens that section. Editing a name and pressing Back
asks about unsaved changes. A member who is not an admin sees no Admin row.
Android Back returns from a section to the list, then to the previous screen.

### Slice 3: Dates and names

- **Status:** proposed

**Outcome** Dates are short and consistent, and each action has one name.

**Changes for members** "Sat, Jan 2 · 10:00 AM" replaces "Sat, Jan 2, 2027,
10:00 AM PST". "Plan a Meetup" and "Anyone Free?" are the names everywhere.

The slice covers:

- Shared helpers in `client/src/time.ts` for a meetup's date and time, a date
  without a time, and a relative time: "Just now", "12 min ago", "3 hr ago",
  "Yesterday", then "Dec 12". The exact time stays in the `time` element and
  its tooltip.
- The year appears only when it differs from the current one. Around the new
  year, dates within the next six months leave it out.
- The time zone appears only when a meetup's planning zone, or the zone being
  chosen, differs from the device's. Admin, reports, exports, notifications,
  and the picker for a repeated clock hour keep full dates and zones.
- "Plan a Meetup" replaces Organize, New meetup, and Plan a meetup. "Anyone
  Free?" replaces Quick invite as the action and page name. Help, the daily
  tips, and `docs/operations.md` match.
- Title case for headings, including "Around the Crew", "Upcoming Meetups", and
  the roundup card's section names. Sentences and questions stay as they are.
- "Time to come" replaces "Time to be decided" and "Waiting for a proposed
  time" when a meetup has a date but no time.

**Verify** Unit tests for the helpers: another year, New Year's Eve looking at
January, a device zone that differs from the planning zone, both clock changes,
and each relative step. A search of `client/src` finds none of the retired
names. The journeys that use those names pass.

### Slice 4: Meetups list

- **Status:** proposed
- **Depends on:** Slice 1, Slice 3

**Outcome** Every row on Meetups shows when it is and where the member stands.

**Changes for members** Meetups is one list in date order, with date blocks,
status chips, and filters. The separate "next confirmed" card goes away.

The slice covers:

- Rows show a date block, the title, a short time line, and one chip. The line
  says "proposed" until a time is confirmed, so a chip never makes a proposal
  look settled. Recurring meetups say how often they repeat.
- The chip follows this order:

  | Meetup | Chip |
  | --- | --- |
  | In the past | Its current history label |
  | No time, and you organize it | Pick a time |
  | No time, and your free time covers part of the date | Finding a time |
  | No time, and it does not | Add free time |
  | Has a time, and you have not replied | Reply needed |
  | Has a time, and you have | Going, Maybe, or Can't make it |

- The server adds `freeTimeCounted` to a meetup without a time: whether the
  viewer has free time within its dates. It is about the viewer only.
- Filters for All, Reply Needed, and Going with counts, as toggle buttons. Going
  includes Maybe. Under Reply Needed, rows also show the Yes, Maybe, and No
  buttons, so replying from the list still takes one tap.
- Groups for This Week (the next seven days, counting today) and Later.
- A virtual meetup whose call can be joined keeps its Join button on its row.
- Quick invites, the Activity Ideas tab, series views, the reminders under the
  list, and Meetup History stay. "Anyone Free?" moves to a row under the list.
- A row that changes after a reply stays in place until the member leaves the
  page or changes the filter, and focus stays on it.

**Verify** Unit tests for each chip and both groups, including a meetup that
crosses midnight and one dated in another time zone. API tests that
`freeTimeCounted` follows weekly hours, one-time hours, and exceptions, and
never describes another member. Journeys for replying under the filter, a
series row, the join button, and an empty list.

### Slice 5: Home

- **Status:** proposed
- **Depends on:** Slice 4

**Outcome** Home opens on the one meetup that matters most and lets the member
reply there (P2, P3, P4).

**Changes for members** The first card follows one rule and has reply buttons.
"Call Someone" replaces "Open chat". Meetups you need to know about sit together
under Your Meetups.

The slice covers:

- The server picks the first card by P2 and returns it with what the reply
  buttons need: the member's answer, proposal version, and organizer and series
  details. The existing response fields stay for older Android apps.
- The card says why it is there: "Up Next · Reply Needed", "Up Next · Today",
  "Up Next", or "Finding a Time". Under (a) it also links to the number of
  meetups that need a reply.
- After a reply, the same card stays with the saved answer for the rest of the
  visit, and offers the next meetup as a link. It never swaps a new meetup under
  the member's finger.
- Answering a proposal that changed meanwhile keeps today's behavior: the card
  reloads and says so.
- Call Someone opens Crew showing members available to call, with the number
  available now when there are any. The member does not count themselves.
- Your Meetups shows up to three others with the rows from slice 4 and a See
  All link. Active quick invites, updates to your meetups, private reminders,
  ideas, and the tip keep their places. The unread chat line goes, because the
  Chat tab shows it.
- Around the Crew uses relative times. A member's own "joined the crew" entry is
  hidden from them only.
- From 760px, two columns: the first card and Your Meetups on the left, members
  available to call and Around the Crew on the right.

**Verify** API tests for each step of P2: tonight's Yes against an earlier
unanswered proposal, a meetup under way, a Maybe, a No, a recurring date, an
organizer's own meetup, a blocked organizer, and nothing upcoming. Journeys for
replying from the card, replying to a changed proposal, joining a call from the
card, and a new member's first Home without their own entry. Keyboard focus
stays on the pressed reply.

### Slice 6: Meetup page

- **Status:** proposed
- **Depends on:** Slice 4

**Outcome** A meetup page answers when, where, and who before anything else,
and a meetup with no time yet gives the member something useful to do (P6).

**Changes for members** When and Where always show, even when undecided.
Calendar and Share appear after you reply. Everyone can see how many people have
not replied, without names.

The slice covers:

- One line under the title for the type, length, and organizer replaces the
  four chips. When and Where follow in one card. A missing place reads "Place to
  be decided", and a virtual meetup says "Online" with its Join button when it
  can be used. An address still opens the map.
- When says "proposed" until the organizer confirms.
- After a reply, a sentence confirms it. For a member who hides their name in
  response lists, it says they appear as "Crew member".
- Calendar shows only for a confirmed time, as today. Before a reply, sharing
  is in the ⋯ menu with copy link. Organizers always see Share. Duplicate,
  edit, and delete stay in that menu under their current permissions.
- Who's Coming lists Going, Maybe, Can't Make It, and No Reply, and leaves out
  empty groups. Names still respect the setting that hides them. The server
  sends everyone the number of active members who have not replied, and no
  names for that group.
- The organizer's separate reply totals merge into Who's Coming. Confirming,
  rescheduling, and proposing another time stay as prominent as they are now.
- With no time yet, the page shows the date, the place, and one card: "Help
  Find a Time" with a link to Free Time, or "Your free time is counted" when
  `freeTimeCounted` is true. It says the organizer sees how many people can
  come and not their hours. Replies and Who's Coming appear once there is a
  time.
- Series links, welcome note and greetings, photos, feedback, and Meet Again
  stay.

**Verify** API tests that members other than the organizer receive the count
and never the identity of someone who has not replied or who hides their name.
Journeys as an invitee and as an organizer for: no time, proposed, confirmed,
completed, virtual, and one date of a series. An in-person meetup with no place
says so in each.

### Slice 7: Crew

- **Status:** proposed
- **Depends on:** Slice 1

**Outcome** Members who can take a call are the first thing on Crew, one tap
from calling (P5).

**Changes for members** Crew starts with who is free to call now, then everyone
in compact rows. There is a search and a Free to Call filter.

The slice covers:

- The directory moves from `main.tsx` to its own file.
- Free to Call Now lists other members with `availableToChat`. A call button
  shows when their number is shared with the viewer, and a message button always
  shows. Without a number the row reads "Message to set up a call".
- Everyone is a compact row with a photo, name, and message button. Tapping the
  row opens the profile, which keeps the phone and email that leave the list.
  The viewer's own row says "You" and has no buttons.
- Search matches names as you type and says when nothing matches. The filter
  shows its count, and `/crew?show=available` opens Crew with it on. When nobody
  is available, that view says so and offers Anyone Free?.
- Neither the page nor the server's response says how long someone is free.
- Blocked members look and behave as they do now, with no contact buttons.
- The list still refreshes every 30 seconds without moving focus or the row
  being tapped.

**Verify** Journeys for a member available with a number, available without one,
available but blocked, and nobody available. The API test that covers crew
fields still shows no hours. At 390px at least six rows fit on the first screen
below the search.

### Slice 8: Chat

- **Status:** proposed
- **Depends on:** Slice 1

**Outcome** Chat uses the full width, and the message box says what it is for.

**Changes for members** Messages sit directly on the page instead of in a card
inside a card. Times under messages are short.

The slice covers:

- The outer cards go. Conversations are a scrolling row on phones, with New
  Message always in view, and stay a side list on desktop.
- The empty message box reads "Message the crew", "Message Priya", or "Post an
  announcement". It is a hint, not content: it never becomes part of a draft,
  and the box keeps its accessible name.
- A message shows only its time, because the divider gives the day. The full
  date is available on hover and to screen readers.
- Messages from one person within five minutes share one name and photo. A new
  day, the New Messages line, a system message, a reply, or a poll starts a new
  group. Each message keeps its own actions and reactions.
- The install reminder sits above the conversation instead of inside it.

**Verify** Journeys for drafts, mentions, editing, replies, reactions, polls,
photos, the New Messages line, and loading older messages, with the scroll
position held. Direct messages and announcements, which the review did not
cover, at 390px and 1440px.

### Slice 9: Notifications without the nagging

- **Status:** proposed

**Outcome** Members turn on the notifications that matter with one choice, and
new members are not asked twice on the same day (P8).

**Changes for members** Setup ends with "Turn On the Essentials" and a Customize
option. No notification prompt appears in the first week after setup.

The slice covers:

- The essentials are direct messages, mentions, meetup invitations, meetup
  times to vote on, confirmed meetup updates, and starting-soon reminders. The
  server owns that list as a new `essentials` value beside `all`, for web and
  Android. Turning them on leaves other choices alone and asks for permission
  once.
- The last setup step shows the essentials card. Customize opens the full
  settings in place. When this device already has notifications on, the step
  says so instead of asking.
- When permission is refused, or the browser cannot do it, the card shows the
  existing guidance and setup can still be finished.
- Finishing setup starts the prompt's existing one-week wait, using
  `notification_prompt_at`. No migration is needed.
- The weekly prompt offers Turn On the Essentials, Customize, and Not Now. After
  the first week it follows today's rule: at most weekly, and never when a
  device has something on.
- Profile's notification settings gain the same button above the full list.

**Verify** Server tests for the preset on both transports, and for the prompt at
the end of setup, at six days, at seven days, after rerunning setup, and with a
device already on. Journeys with permission granted, refused, and unsupported.
An older client that sends single categories still works. The emulator covers
the Android permission request.

### Slice 10: Setup and the terms gate

- **Status:** proposed
- **Depends on:** Slice 1

**Outcome** Setup is one step shorter, and the first screens explain themselves
in the app's own voice (P8).

**Changes for members** Free time is one setup step instead of two. The terms
screen says what you are agreeing to and why.

The slice covers:

- "How your free time works" and "Add your free time" become one step. Stored
  step numbers stay as they are, and a member who stopped at the removed step
  resumes at the merged one. Progress counts eight steps.
- The privacy promise stays beside the hours it describes, and Skip for Now
  still records that free time was skipped.
- The terms screen links to the Terms of Service and the Privacy Policy as rows,
  then Agree and Continue, then Sign Out. Deleting an account moves below a
  divider as a sentence. The wording works for someone who never accepted and
  for someone accepting a new version, and makes no claim about what changed.
- Reading either document and coming back returns to the same place.
- The time zone field lists common United States zones first by plain name, such
  as "Pacific Time", then all others. The saved values do not change.

**Verify** Journeys for a new account, resuming at each stored step including
the removed one, closing and resuming, and rerunning setup. The terms screen for
a member with no accepted version, one with an old version, and a Google-only
member who deletes their account from it.

### Slice 11: Plan a Meetup

- **Status:** proposed
- **Depends on:** Slice 1

**Outcome** A member can plan a meetup from one short form that always shows the
next step, with or without saved free time.

**Changes for members** The form asks what, what day, how long, what time, and
where. Everything optional is under More Details. One button at the bottom
proposes the meetup.

The slice covers:

- Length offers 30 minutes, 1 hour, 2 hours, and Other, which takes any length
  the server accepts.
- Suggested times are choices in one list, with how many of the crew are free,
  and "Pick another time" in the same list. "See nearby dates" opens the
  existing options three days either side.
- One button stays in view and names the choice: "Propose Sat, Jan 2 · 10:00
  AM". Before a time is chosen it reads "Pick a Time to Continue" and moves
  focus to that question. Changing the date or length clears a time that no
  longer applies and says so.
- With no saved free time, the time field is open from the start. The form shows
  how many of the crew are free, and asks the organizer to confirm they are
  available, as it does today. An offer to add free time follows.
- Going to Free Time and back keeps the draft for that browser tab, for that
  member only. Proposing the meetup or signing out clears it.
- Place, description, welcome note, and repeat keep their limits and privacy
  hints. An error in a hidden field opens More Details and moves focus to it.
- Repeating meetups, duplicates, Meet Again, and starting from an activity idea
  keep their review steps. Rescheduling uses the same time list and one button,
  and still shows how it affects replies.

**Verify** Journeys for planning with suggestions, with none, with no free time,
with a time outside saved hours, on a clock-change day, as a weekly series, from
an idea, as a duplicate, and as a reschedule. A draft survives the trip to Free
Time and is gone after signing out.

### Slice 12: Desktop layout

- **Status:** proposed
- **Depends on:** Slice 1, Slice 2

**Outcome** Desktop uses its width: a side rail, wider content, and no zoom (P7).

**Changes for members** On a computer, the navigation moves to the left side and
pages show more at once. Text is 16px, a little smaller than it is now.

The slice covers:

- From 1024px, a side rail with the five destinations and the member at the
  bottom. Below that, the phone header and tab bar, with content centered and at
  most 720px wide. The top navigation goes away.
- `--shell-zoom` and every calculation that uses it are removed, including the
  viewport handling for dialogs, setup, and chat.
- Content grows to at most 1120px. Forms and reading pages stay narrower so
  lines remain comfortable.
- Home uses the wider area for its two columns. When slice 5 has not merged, its
  current columns use it instead.
- Dialogs, toasts, menus, the photo viewer, and the skip link are placed for the
  rail.

**Verify** Every main screen at 768, 1023, 1024, 1440, and 1920px, and at
1440px with browser zoom at 200%, which falls back to the tab bar. At 1440×900,
Home shows the first card, Your Meetups, members available to call, and at least
three activity items without scrolling. Chat's scrolling, mention list, and
photo viewer work. The Android app and touch tablets keep 44px targets.

## Considered and set aside

- **A light theme.** The review raised it as an option and nobody asked for it.
  Every token would need a second value, so it would be a plan of its own.
- **Showing how long someone is free.** It would break a promise the app makes
  in setup and in Profile. A separate opt-in could be planned later.
- **Status lines under crew names,** such as "Usually free evenings". Most would
  reveal schedules, and the rest need data the list does not have.
- **Naming members who have not replied.** It would put pressure on people for
  being quiet.
- **Hiding the notifications tip from new members.** Everyone sees the same
  daily tip, and removing the dialog already ends the repeated asking.
- **Splitting the refresh into several plans.** The slices share one design and
  a few files, and one plan keeps their order visible.

## Risks

- **Many label changes at once.** The browser journeys depend on labels, so
  each slice carries its own updates, and slice 3 takes the shared renames
  first.
- **Members have habits.** Profile and Help move in one release. The avatar has
  a clear label, old links still work, and Help explains the new places.
- **Text size affects every fixed height.** Slice 1 goes first and is checked on
  its own.
- **Chat's scrolling depends on measured row heights.** Slices 1, 8, and 12
  each test it, and slice 8 can drop grouping without losing the rest.
