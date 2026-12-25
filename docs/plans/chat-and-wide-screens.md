# Chat and wide screens

**Status:** active

**Follows:** [Design refresh](design-refresh.md)

Proposed on Dec 24, 2026, from a design study of version 2.0 at `2671b37`. It
changes how Chat looks at every width, and how Chat, Meetups, and Crew use a wide
window. It also gives the app a new logo and icons. The design refresh stays
complete, and its lasting rules still apply.

[Planning index](../plans.md)

**Goal** Chat reads like a modern messenger at every width, and members on a wide
desktop window see Chat, Meetups, and Crew use the space well. The app has a logo of
its own, the same one everywhere.

## Why

The user found that Chat and other pages "look a little awkward with so much
whitespace in the new 2.0 design", and asked for a design pass "especially on the
chat". The study used the demo crew at 2000×1190, 1440×900, and 390×844. It found:

- Every chat bubble is 90% of the column wide, whatever its text. "Morning all"
  gets a bubble about 800px wide on a wide window. So does the daily roundup.
- The photo, name, and time sit inside the bubbles, and grouped messages are only
  4px closer together than others. It is hard to see who is speaking.
- Pages are at most 1,168px wide. A 2000px window leaves about 325px empty on each
  side of Chat, Meetups, and Crew.
- A conversation has no header, and the conversation list has no photos.
- Meetups rows are 1,120px wide, with the title at one end and the status at the
  other. Three full-width bars sit under them.
- Crew is one 1,120px column of 20 rows, about 1.5 screens tall.

The evidence comes from desktop Chromium. It does not cover real phones, screen
readers, or Announcements. Slices that touch those check them.

The user then asked for a new logo and icon "while we're at it". Today's icon is
eight plain white bars, and in the app it is a text asterisk in a gray circle. The
two do not match, and neither says anything about a crew.

## Decisions

1. **Chat fills the window on wide screens.** The conversation list docks beside
   the side rail, and the conversation fills the rest, with messages in a centered
   reading column. This is layout A of study `chat-pass@1` (user, Dec 24, 2026).
2. **Very wide screens get a details panel.** In Crew Chat it shows who is free to
   call now, what is up next, and the member count. In a direct message it shows
   the person's card with Call and Profile (user, Dec 24, 2026).
3. **The rest of study `chat-pass@1` is approved as shown** (user, Dec 24, 2026):
   - Bubbles fit their text. Messages are grouped under one name and time, with
     the photo beside the last bubble. Your own messages show only a time.
   - Days are chips. Reactions overlap the lower edge of the bubble. A message
     that mentions you has an accent edge. On desktop, actions appear beside the
     bubble. Roundup, tip, and shared meetup cards stay card-sized.
   - The conversation list has photos, a "Direct Messages" label, bolder unread
     rows, and a compact New Message button. A conversation has a header with a
     title and subtitle, and a call button in a direct message when the person is
     free.
   - The message box is a pill with a round Send button. The jump button is round,
     with a count.
   - Phones keep the row of conversations above the messages, now with photos.
   - Meetups on wide screens has a side column for Anyone Free?, Crew Chat, and
     reminders. Crew on wide screens has search beside the filters, and its
     members flow into columns.
4. **Build it through to a green pull request.** Merging to `master` and deploying
   still need the user's hands-on testing and explicit approval (user, Dec 24,
   2026).
5. **The new mark is "Raised Arms",** concept 3 of study `logo@1` (user, Dec 24,
   2026). It is a V for Virtue that is also a person with their arms up. In a
   512 × 512 view box:
   - The V is one stroke along `M124 196 256 424 388 196`, 68 wide, with round ends
     and joins and no fill, in the app's amber `#e9a45f`.
   - The head is a circle at (256, 152) with a radius of 50, in warm white `#fbe9d2`.
   - The background is the app's dark `#101010`.

The palette, tokens, system font, dark theme, and tone of voice stay, as design
refresh decision 2 says. Its decision 13 on text sizes and layout stays too.

## Proposed with this plan

The user has not confirmed these. Merging this plan approves them. Each slice says
where it uses them.

- **Delivery branch.** Build on `release/2.1`, as described in the next section.
- **Version.** The rollout is version 2.1.0.
- **Measurements.** The reading column is at most 46rem wide. A bubble is at most
  34rem or 86% of the column, whichever is smaller, and 88% below 1024px. Roundup
  and tip cards are at most 30rem, and shared meetup and quick invite cards at most
  26rem. Groups are 12px apart, and bubbles in a group 3px apart.
- **Conversation list width.** 20rem from 1280px and 16rem from 1024px to 1279px,
  never more than a third of the Chat page. With 20rem at 1024px, the conversation
  would get only about 470px.
- **Details panel width.** The panel is 20rem wide, never more than a third of the
  Chat page, and shows from 1600px, with no button to hide it. At 1440px it would
  leave the conversation about 568px. Below 1600px, the header has the same call and
  profile actions.
- **"Meetups Together" is left out** of the direct message panel. The study shows
  it, but the app's meetup lists do not say who is coming. The panel shows the
  photo, name, whether they are free to call, About Me, their sober date when
  shared, and Call and Profile.
- **Conversation order.** Crew Chat, Announcements, then direct messages by recent
  activity. Today a recent direct message can sit above Announcements, which would
  put Announcements under the "Direct Messages" label.
- **Message previews stay as they are.** The study starts them with a name, such as
  "You:", but the server does not send who wrote the last message.
- **Times.** Each group shows one time. Others' groups show the first message's
  time beside the name, and your own show the last message's time under the last
  bubble. Every message still gives its sender and full time to screen readers and
  on hover.
- **Direct messages show no names** above a group. The time stays.
- **Announcements** get the same bubbles, groups, header, and details panel as Crew
  Chat. The study does not show them.
- **Three actions on hover:** Add reaction, Reply to message, and Message actions.
  Today there are five. Edit and Delete stay in the Message Actions menu, where
  they already are.
- **From 561px to 1023px, conversations become a row above the messages,** as on
  phones. Today that range has a side list. The study changes at 1024px, where the
  side rail starts.
- **The app icon is the amber mark on the dark background.** The study also showed
  the mark on an amber tile. That version is not used.
- **The browser tab icon and the iPhone icon sit on a dark tile,** not on a
  transparent background as today. The warm white head would disappear on a light tab
  bar. The tab icon's tile has rounded corners. The iPhone file fills its square,
  because the iPhone rounds the corners itself.
- **The notification and badge icons on Android are one color,** the same shape in
  white, because Android draws them as a silhouette.
- **In the app, the drawn mark replaces the text asterisk and its gray circle**
  beside "Virtue Crew". It is decoration there, hidden from screen readers as today.
- **One drawing is the source.** A single SVG file of the mark is committed, and the
  scripts make every PNG from it, so the mark cannot drift between sizes.
- **Icon files keep their names, and their addresses get `?v=2`** in the manifest
  and `client/index.html`. Chrome offers an installed app a new icon only when the
  manifest's entry for it changes, so a new picture at the same address could go
  unseen.
- **The Android app gets the new launcher icon, splash, and notification icon in its
  next app release,** which is not part of this plan. Slice 6 makes the files.

Not changing, apart from the new mark beside the name: Home, Free Time, Profile,
Setup, Admin, Help's layout, and the sign-in pages.

## The release branch

`master` deploys to members on every merge. Under this proposal nothing from this
plan reaches them until `release/2.1` merges into it, the way 2.0 was released:

- This plan merges into `master` first, and the build creates `release/2.1` from
  that commit with the same branch protection as `release/2.0`. CI already runs for
  `release/*` branches.
- Wherever the workflow says "default branch", slices 1 to 6 use `release/2.1`.
  They branch from it, open their pull requests against it, and record their status
  there. The copy of this plan on `master` stays as approved until the rollout.
- Fixes and features outside this plan still go to `master`. The build merges
  `master` into `release/2.1` through a pull request before each new group of
  slices. Nothing goes from `release/2.1` to `master` in parts.
- Members see nothing until slice 7, so slices 1 to 6 merge on green and slice 7
  waits for the user's testing.
- `release/2.1` never deploys. The build keeps a local preview of it running with
  the demo crew, so the user can try it as it grows. It never uses the live
  database.

**If the user prefers `master` directly,** this section and slice 7 go, the
`Merge` item of slices 1 to 6 becomes `after testing`, and "Delivery branch" above
says so. Each slice then reaches members on its own, and CI sets the version.

## Working rules for every slice

- Keep what the study leaves out. It shows the usual case. All of this stays
  reachable and correct: reply quotes and the jump to the quoted message, the
  reaction picker, the Message Actions menu, editing in place, deleted messages,
  reports, copied links, photos and their viewer, polls, shared meetups with
  replies, quick invites, meetup photo cards, the daily tip, daily roundups, join
  and attendance notices, celebrations, mentions and their picker, the highlight on
  a linked message, Load older messages, the New Messages line, drafts, blocked and
  muted states, the reconnecting spinner, every Chat reminder, and the press and
  hold hint.
- The study sets look and layout, not wording. Keep today's headings, labels, and
  card content unless a slice names a change. Its 13px, 15px, and other in-between
  text sizes become 16px, 14px, or 12px.
- No slice is expected to change the server. A slice that finds it needs to stops
  and reports why before building that part. Any agreed change only adds fields or
  values, because installed Android apps carry an older client.
- Every existing URL keeps working, including `/chat`, `/chat/announcements`,
  `/chat/dm/<id>`, links to one message, and `/crew?show=available`.
- Keep these accessible names, which `e2e/crew.spec.ts` uses: New Message, Send,
  Chat actions, Jump to bottom, Message actions, Conversations, and Message
  history. A slice that moves or renames another control updates its journeys in the
  same pull request.
- Each message stays one `li` in the message list, with no element around a group.
  Scroll position, read tracking, message links, and focus all measure those rows.
- `.chat-surface` does not clip its overflow. On a short screen, the reminder and
  tab bar still hide while typing.
- Touch targets stay at least 44px on touch devices, and text contrast at least
  4.5:1. Focus rings, the skip link, pressed states, and reduced motion keep
  working.
- Each slice checks its screens at 320, 390, 768, 1024, 1440, 1600, and 2000px
  wide, and with the browser's text size at 200%. No width scrolls sideways.
- A slice that changes what members see or do updates `docs/operations.md` and
  `client/src/help-content.tsx`.
- Before a pull request: `npm test`, `npm run build`, and the browser journeys for
  the changed screens. CI runs the full suite.

## Slices

| Can start | Slices | Why |
| --- | --- | --- |
| Right away | 1, 5, 6 | They need nothing else |
| After 1 | 2 | It edits the same Chat files, after the messages are settled |
| After 2 | 3 | It places the finished messages and message box in the new layout |
| After 3 and 5 | 4 | It adds a column to that layout, and uses the shared width check |
| After all the others | 7 | It releases the finished work |

Slices 1 to 4 all edit `client/src/chat.tsx`, so they run one after another. Slice
5 can run beside slices 1 to 3. It shares only `client/src/styles.css`,
`e2e/crew.spec.ts`, `docs/operations.md`, and `client/src/help-content.tsx` with
them, in different sections. Slice 5 owns the shared width check, and slice 4 uses
it.

Slice 6 can run beside any of slices 1 to 5. It shares only
`client/src/styles.css`, `docs/operations.md`, and `client/src/help-content.tsx`
with them, in different sections.

None of slices 1 to 6 has a `Risk` item. They change only the client's layout,
styles, and icons, and no data, permissions, or server messages.

The mockup for slice 6 is from study `logo@1` and shows the chosen mark beside
today's. The other five are copies of study `chat-pass@1`, unchanged, one for
each slice it covers. They still show the old mark, which slice 6 replaces. Each
opens on Chat with layout A. Add `?view=chat`, `?view=meetups`, or `?view=crew`
to the address to change the page, `&conv=crew` or `&conv=dm` to change the
conversation, and `&details=1` for the details panel. Narrow the window below
1024px for the phone layout. `&layout=center` shows layout B, which was not
chosen. The bar at the top is not part of the app.

### Slice 1: Chat messages

- **Status:** authorized on Dec 24, 2026
- **Merge:** on green
- **Touches:** `client/src/chat.tsx`, `client/src/chat-grouping.ts`, `client/src/chat-roundup.tsx`, `client/src/styles.css`, `client/src/help-content.tsx`, `client/test/chat-grouping.test.ts`, `e2e/crew.spec.ts`, `docs/operations.md`

Mockup: [Chat messages](mockups/chat-and-wide-screens/1.html)

See `?view=chat&conv=crew` and `?view=chat&conv=dm`.

**Outcome** You can see at a glance who said what in Chat, on a phone or a desktop.

**Changes for members** Bubbles fit their text. One person's messages sit together
under one name and time, with their photo beside the last one. Your own messages
sit on the right with only a time. Cards are card-sized. On desktop, three actions
appear beside a message.

The slice covers:

- Bubble widths, group spacing, and the corner that marks the end of a group
  (decision 3 and the proposed measurements). A photo, poll, quote, or code block
  can fill the bubble's largest width, and long links wrap.
- The end of a group, from a new helper in `client/src/chat-grouping.ts` that uses
  `joinsPreviousGroup` for the next row. The rules for what starts a group do not
  change. The photo sits inside the group's last `li`, and moves when a new message
  joins the group.
- One visible time per group, as proposed. "Edited" and "Deleted by" stay on the
  message they belong to. Inside a group they show without a time.
- Opening a profile. In Crew Chat and Announcements the name is the button, and
  selecting the photo with a pointer does the same. In a direct message, which
  shows no name, the photo is the button, named "View <name>'s profile", with a
  44px target on touch. On phones it is the way to reach Block and contact sharing
  from the conversation.
- Day chips: Today, Yesterday, or a date with its weekday, such as "Tue, Dec 22",
  from `shortDate`. The New Messages line stays.
- Reactions over the bubble's lower edge, with 12px text. On touch devices each has
  a 44px target that does not cover the message's text or its neighbor.
- The accent edge when a message by someone else mentions you or everyone.
- Hover and keyboard actions beside the bubble. When there is no room beside it,
  they sit over the bubble's top inner corner. The row stays hovered while the
  pointer crosses the gap. Touch keeps press and hold and its screen reader button.
- Card widths for the roundup, daily tip, shared meetups, meetup photos, and quick
  invites, and centered, quieter join and attendance notices. Their content does
  not change.

**Verify** A unit test covers where groups end: a different sender, more than five
minutes, a new day, a reply, a poll, a system row, the New Messages line, and the
last message. Replace the journey "chat uses 90% bubble width on mobile and desktop
with compact desktop text" with one that checks that a short message is narrower
than a long one, that no bubble passes its limit, and that cards keep theirs.
Update the journeys that select Edit message or Delete message on hover to use
Message actions. Run the journeys for grouping, grouped actions, loading older
messages, message links, attendance notices in older history, editing, reactions,
polls, photos, shared meetups, roundups, and crew profiles from Chat. Loading older
messages and a new message joining a group both hold the scroll position. Check
Announcements, a deleted message inside a group, and a direct message by hand.

### Slice 2: Message box, jump button, and reminders

- **Status:** authorized on Dec 24, 2026
- **Merge:** on green
- **Depends on:** Slice 1
- **Touches:** `client/src/chat.tsx`, `client/src/styles.css`, `client/src/help-content.tsx`, `e2e/crew.spec.ts`, `docs/operations.md`

Mockup: [Message box and jump button](mockups/chat-and-wide-screens/2.html)

See `?view=chat&conv=crew` for the reminder and `?view=chat&conv=dm` for the jump
button.

**Outcome** Writing a message and catching up take less space and look like one
control each.

**Changes for members** The message box is a rounded pill with + inside it and a
round Send button beside it. The jump button is a round arrow with a count. The
reminder above the conversation is one slim line where it fits.

The slice covers:

- The pill message box (decision 3). It grows with the text as today, keeps
  the same corner size when it is tall, and shows one focus ring around the whole
  pill.
- + inside the pill, still named Chat actions, and a round Send button with an
  arrow. While sending, the spinner replaces the arrow and nothing moves.
- Photo previews, the reply and edit bars, the mention list, and errors, all still
  attached to the box. The mention list and menu measure from the box, so check
  where they open.
- The round jump button at the lower right, still named Jump to bottom. Its badge
  shows the number of new messages, and screen readers still hear that they are
  unread. It never covers the message box or a focused action.
- The slim style for all five Chat reminders. Their text, links, and dismissal do
  not change. They stay directly in `.chat-main`, and wrap at 320px and at 200%
  text.

**Verify** Update the journey for unread counts on both layouts, which expects "N
new" as text, and the one that expects the menu button, box, and Send to share one
height and lower edge. Run the journeys for composer focus, touch Enter and Send,
retry after a failed send, drafts, the mention list on a short phone, reminders on
touch devices, no reminder while typing on a short phone, and large text at desktop
widths. Check a message of ten lines, a photo with text, and a reply at 320px and
1440px by hand.

### Slice 3: Chat on wide screens

- **Status:** authorized on Dec 24, 2026
- **Merge:** on green
- **Depends on:** Slice 2
- **Touches:** `client/src/chat.tsx`, `client/src/chat-conversations.tsx`, `client/src/main.tsx`, `client/src/styles.css`, `client/src/help-content.tsx`, `e2e/crew.spec.ts`, `docs/operations.md`

Mockup: [Chat on wide screens](mockups/chat-and-wide-screens/3.html)

See `?view=chat&conv=crew` and `?view=chat&conv=dm`, then narrow the window below
1024px for the row of conversations.

**Outcome** Chat uses the whole window, and you always see which conversation you
are in and who is free to call.

**Changes for members** From 1024px, the conversation list sits against the side
rail and the conversation fills the rest. Conversations show photos, and Crew Chat
and Announcements come before Direct Messages. A header names the conversation and
offers a call when the person is free. Below 1024px, conversations stay in a row
above the messages, with photos.

The slice covers:

- The Chat page without the 1,168px limit or page padding from 1024px, set only for
  Chat. The message list, message box, and reminder each center on the 46rem
  reading column (decision 1). The scroll bar stays at the edge of the
  conversation.
- The docked list at the proposed widths, with the page heading "Chat" and a
  compact New Message button. The list scrolls on its own.
- A new `client/src/chat-conversations.tsx`, which takes the conversation list and
  its rows out of `chat.tsx` and adds the header.
- Rows with photos, bolder unread names and previews, and a green dot for someone
  free to call, which screen readers hear as "Free to call now". Crew Chat and
  Announcements have icons. The link names do not change.
- The proposed order, made in the client from the order the server sends. New
  direct messages with only a draft stay last.
- The header. Crew Chat shows "20 members · 1 free to call now" and a link to Crew,
  and leaves out the second part when nobody is free. The count is every member the
  Crew page lists. The free count leaves out you and anyone blocked. Announcements
  shows "Posts from the Operator". A direct message shows the photo, name, "Free to
  call now" when true, View Profile, and a call button named `Call <name>`.
- The call button only when the person is free and the server sent a phone number,
  as on Crew. It uses `phoneHref`.
- Fresh availability while Chat is open, with `useCrewRefresh` as on Home. A
  refresh does not move focus or the scroll position.
- The row of conversations at every width below 1024px. It keeps New Message
  pinned, scrolls the open conversation into view, and has no header below it.

**Verify** Update the journey "Announcements joins the conversation order and
reserves its composer for the Operator" for the new order. A new journey checks, at
1024, 1440, and 2000px, that the list touches the side rail, the conversation
reaches the window's edge, and messages stay within the reading column. It checks
that the call button follows availability and a shared phone number, and is missing
for a blocked member. Run the journeys for the pinned New Message button, unread
badges on both layouts, focus when opening and switching conversations, the side
rail at 1024px, readable text, and message links. Resize across 1024px with a draft
and a scrolled conversation, and check that both survive.

### Slice 4: Chat details panel

- **Status:** authorized on Dec 24, 2026
- **Merge:** on green
- **Depends on:** Slice 3, Slice 5
- **Touches:** `client/src/chat.tsx`, `client/src/chat-details.tsx`, `client/src/crew-profile.tsx`, `client/src/home-meetups.tsx`, `client/src/styles.css`, `client/src/help-content.tsx`, `e2e/crew.spec.ts`, `docs/operations.md`

Mockup: [Chat details panel](mockups/chat-and-wide-screens/4.html)

See `?view=chat&conv=crew&details=1` and `?view=chat&conv=dm&details=1`.

**Outcome** On a very wide window, someone to call and what is coming up are beside
the conversation.

**Changes for members** From 1600px, Crew Chat and Announcements show who is free
to call, your next meetups, and the number of members. A direct message shows the
person's card with Call and Profile.

The slice covers:

- A panel named Details to the right of the conversation, in a new
  `client/src/chat-details.tsx` (decision 2). It scrolls on its own. Its width
  check is `100rem`, which is 1600px at normal text size, so larger browser text
  gives the space back to the conversation.
- Free to Call Now: up to four members, with the same rules and row behavior as
  Home. The section is missing when nobody is free.
- Up Next: `featured` from `GET /home`, then the first of its `yourMeetups`, each
  with its status. The client does not pick its own. The section is missing when
  there are none.
- In This Chat: a few photos, the member count, and a link to Crew.
- The person's card, from `useCrewProfile`, because the crew list does not include
  About Me or the sober date. Call follows the same rule as the header, and Profile
  opens the same dialog. A blocked member's card shows only what the server sends,
  with Profile and no Call.
- Loading only when the panel is on screen. Narrower windows make no extra
  requests. Data refreshes on the events Home and profiles already use.
- Failures inside the panel only: an error with a retry in its section. Messages
  and the message box keep working. The person's card never shows details from the
  conversation before it.

**Verify** A new journey at 1600px covers Crew Chat with and without someone free,
with and without meetups, and a direct message with and without a shared phone
number, sober date, and About Me. It switches quickly between two people and checks
that the card matches the conversation, blocks a member, and makes one request fail
while a message still sends. At 1599px the panel is missing and no request to
`/api/home` is made from Chat. Run the journeys for crew profiles from Chat and
Home's list of members free to call.

### Slice 5: Meetups and Crew on wide screens

- **Status:** authorized on Dec 24, 2026
- **Merge:** on green
- **Touches:** `client/src/meetups.tsx`, `client/src/crew-directory.tsx`, `client/src/home.tsx`, `client/src/media-query.ts`, `client/src/styles.css`, `client/src/help-content.tsx`, `e2e/crew.spec.ts`, `docs/operations.md`

Mockup: [Meetups and Crew on wide screens](mockups/chat-and-wide-screens/5.html)

See `?view=meetups` and `?view=crew`.

**Outcome** Meetups and Crew fit more on a wide screen, with less empty space
between a name and its buttons.

**Changes for members** From 1024px, Anyone Free?, unread Crew Chat messages, and
reminders sit beside the meetups list. Crew has its search beside the filters and
shows members in columns. Narrower screens do not change.

The slice covers:

- A shared width check in a new `client/src/media-query.ts`, taken from
  `client/src/home.tsx`, which then uses it. Home does not change.
- Meetups in two columns from 1024px, as Home has (decision 3): quick invites,
  meetups, and Meetup History on the left, and a side column on the right, 21rem
  wide but never more than two fifths of the page, so large text leaves room for the
  list. The heading, Plan a Meetup, and tabs stay above both. The page keeps its
  1,168px limit.
- The side column: the Anyone Free? card, then Crew Chat when there are unread
  messages, then reminders. It stays in view while the list scrolls. Anyone Free?
  stays one link with the same name and description, drawn with a "Send a Quick
  Invite" button.
- The same columns when viewing one series, and when there are no meetups. Below
  1024px, everything keeps today's order.
- Crew's search beside its filters from 1024px, wrapping when text is large.
- From 1024px, members in as many equal columns as fit, at least 21rem each and
  17rem for members free to call, and one column when text is too large for two.
  This applies only to the Crew page. Home uses the same rows and stays a single
  column. Rows read left to right in today's order.
- Row behavior as today: a refresh does not move a row that has focus or is being
  pressed, in any column.

**Verify** Update the journey "Plan a Meetup sits beside the Meetups heading and
Anyone Free sits under the list": at 1280px Anyone Free? is beside the list, and at
728px and below it is under it. A new journey checks that Crew shows three columns
at 1440px, two at 1024px, and one at 768px, and that Tab moves in reading order. Run
the journeys for meetup filters and history, series, install and bio reminders,
Crew search and filters, Crew refreshes with focus and presses, long names on
phones, and Home's two columns. Check Meetups with no meetups, with a reminder, and
with unread messages by hand.

### Slice 6: New logo and icons

- **Status:** authorized on Dec 24, 2026
- **Merge:** on green
- **Touches:** `client/assets/**`, `client/public/icons/**`, `client/public/manifest.webmanifest`, `client/index.html`, `client/src/ui.tsx`, `client/src/styles.css`, `client/src/help-content.tsx`, `client/test/notification-worker.test.ts`, `client/android/README.md`, `client/android/app/src/main/res/mipmap-*/**`, `client/android/app/src/main/res/drawable-xxxhdpi/**`, `scripts/install-icons.mts`, `scripts/android-icons.mts`, `test/install-icons.test.mts`, `docs/operations.md`

Mockup: [New logo and icons](mockups/chat-and-wide-screens/6.html)

**Outcome** Virtue Crew has its own mark, the same one everywhere it appears.

**Changes for members** The star is replaced by a V with a head above it, like a
person with their arms up. It is in the app beside "Virtue Crew", in the browser
tab, on browser notifications, and on the icon of the installed web app. An app
that is already installed can keep the old icon for a while.

Where the mark is today:

- One `Brand` component in `client/src/ui.tsx` draws it as a text asterisk. The
  side rail, phone header, sign-in, invite, password reset, loading, terms, public
  information, and setup screens all use that component.
- `client/index.html` names the tab icon and the iPhone icon, the manifest names
  three install icons, and the notification worker names an icon and a badge.
- `scripts/install-icons.mts` makes only the three install icons, and
  `scripts/android-icons.mts` makes the Android files. Both start from a 512px
  image. No script makes the other icons, and nothing in `package.json` runs
  either script.

The slice covers:

- The approved drawing (decision 5) as `client/assets/virtue-crew-mark.svg`, the
  one source, as proposed. It replaces `client/assets/virtue-crew-starburst.png`
  and `virtue-crew-starburst-512.png`, which only the scripts use.
- `scripts/install-icons.mts` making every icon in `client/public/icons/`, and
  `scripts/android-icons.mts` making every Android one, both from that drawing. They
  are still run by hand, and the results are committed.
- Sizes from the mockup. The drawing is 68% of the width of the app icon, 58% of the
  circle a phone cuts from it, and 78% of the tab icon. The scripts draw today's
  star larger, so their sizes change.
- The amber mark on dark install icons, and the dark tile behind the tab icon and
  the iPhone icon, as proposed. The larger notification icon gets the same tile,
  because it is transparent today and notifications can be light.
- The white badge, as proposed.
- The drawn mark beside the name, 28px wide and hidden from screen readers, from the
  same SVG file. As in the mockup, the gray circle goes with the asterisk. The name
  of the link to Home does not change.
- The current names for every icon file that stays. Eight places in
  `e2e/crew.spec.ts` upload the 32px icon as a sample photo, and one checks its
  name, so new names would change many journeys for no gain to members. Old
  addresses also keep working.
- `?v=2` after the icon addresses in the manifest and `client/index.html`, as
  proposed. The files behind them do not move.
- The Android launcher icon, splash, and notification icon, made again so they are
  ready for the next app release. Their names and XML files do not change. The
  launcher's one-color version uses the same shape.
- One line in Help's answer about installing the app: the icon changed in this
  version, and how to get it. The guide and `client/android/README.md` name the new
  source and both scripts.

It depends on no other slice. The server does not change.

**Verify** Update `test/install-icons.test.mts`. It expects a pure white mark, and
the new one is amber and warm white. It still checks that the icons are opaque and
that the maskable icon keeps the mark inside the safe circle, which is 40% of the
icon's width from its center. Add checks that the tab icon and notification icon
have a dark tile and that the iPhone icon is opaque. The badge test keeps its rule
of white on transparent, with a new name. Running both scripts again changes no
file.

Look at the mark at 16, 32, 180, 192, and 512px on dark and light surroundings, and
the Android files in round and square masks. If the 32px icon is hard to read when
the browser shrinks it to 16px, add a 16px file. The amber has a contrast of about
9:1 with the dark background and the head about 16:1. Check that both still stand
out on the side rail. Show a notification in a browser and check its icon, and the
badge on Android. Run the journeys that upload the 32px icon as a sample photo and
the one for the link to Home.

Install the web app from the version before this slice, then update it, in Chrome on
Android and on a desktop. Record what each does. What is known:

- From version 144, Chrome treats an icon as changed only when its entry in the
  manifest changes, and
  [offers the new icon in its menu](https://developer.chrome.com/blog/improvements-to-web-app-updates)
  as an app update. The member can ignore it. Its guide does not say whether `?v=2`
  is enough. If the check shows that it is not, the three install icons get new file
  names, which no journey uses.
- It is not known when other browsers update an installed icon, or whether an
  iPhone does so without adding the app to the Home Screen again. Help promises no
  date.

### Slice 7: Roll out 2.1

- **Status:** authorized on Dec 24, 2026
- **Merge:** after testing
- **Depends on:** Slice 1, Slice 2, Slice 3, Slice 4, Slice 5, Slice 6
- **Touches:** `package.json`, `package-lock.json`, `client/package.json`, `server/package.json`, `docs/operations.md`, `client/src/help-content.tsx`

**Outcome** Members get the finished work in one release, version 2.1.0.

**Changes for members** Everything in slices 1 to 6, at once.

The slice covers:

- A small pull request into `release/2.1` that sets the package versions to 2.1.0,
  updates the App version section of `docs/operations.md`, and reads the guide and
  Help once as a whole. It changes no screens.
- `master` merged into `release/2.1` one last time, then a pull request from
  `release/2.1` to `master`, merged with a merge commit. The `after testing` rule
  applies to this one.
- The version CI will give the release, checked before the merge. CI counts from
  the commits, so a feature that reaches `master` first makes the release 2.2.0. The
  package versions and guide then change to match.
- Rollback: there is no database or server change, so the previous release can go
  back in place. An installed web app may keep the new icon.

**Verify** CI passes on the release pull request. The user tries the local preview
on a phone-sized and a wide window: read and send in Crew Chat, Announcements, and
a direct message; reply, react, edit, and delete; call from a direct message; open
Meetups and Crew; and look at the new mark in the app and the browser tab. The user
approves that revision before it merges.
Deployment then follows the usual path for `master`. The installed Android app
carries its own copy of the screens, keeps working, and gets the new look and icon in
its next app release, which is not part of this plan.

## Considered and set aside

- **Layout B, a centered chat panel at today's width.** The user chose layout A. B
  leaves the empty space at the sides.
- **Separate list and conversation screens on phones.** It adds a tap to reach Crew
  Chat and changes what Android Back does.
- **Messages across the full width of the conversation.** On a 2000px window, your
  own messages and everyone else's would sit about 1,400px apart.
- **Opening message actions with a tap.** Links, photos, polls, and cards already
  use taps, so it needs its own design. Press and hold stays.
- **"Meetups Together" in a direct message.** It needs a new server request. It
  could be planned later.
- **Names at the start of message previews.** They need a new field from the
  server. They could be added later without changing the layout.
- **A button to hide the details panel.** The panel shows only where there is room
  for it. One can be added if members ask.
- **Three other marks from study `logo@1`:** today's eight-ray star warmed up in
  amber, a half star rising over a horizon, and a ship's wheel. Each worked as an
  icon, and the user chose Raised Arms.
- **New names for the icon files.** Many journeys use the current names, and
  `?v=2` should show browsers the change.

## Risks

- **Chat's scrolling and read tracking depend on measured rows.** Slice 1 changes
  every row's height, and a new message can move the photo off the row before it.
  Each message stays one `li`, and the slice tests loading, linking, and joining a
  group.
- **Four slices edit `client/src/chat.tsx` in turn.** A delay in one delays the
  rest. Slice 5 does not wait for them, and slices 3 and 4 put new parts in their
  own files.
- **Many browser journeys measure Chat.** Slices 1 to 3 update them on purpose. A
  journey that fails for another reason is a bug, not a number to change.
- **Edit and Delete take one more click on desktop.** The menu is already how
  phones and keyboards reach them.
- **Chat asks for the crew list every 30 seconds while it is on screen.** Home
  already does this, and it stops when the window is hidden.
- **Members may not recognize the app after its icon changes,** and an installed app
  can keep the old icon for a while, or until the member accepts the update. The app's
  name does not change, and Help says the icon did.
- **The release branch can drift from `master`.** The build merges `master` in
  before each group of slices, and other work on Chat is best kept small until the
  rollout.
