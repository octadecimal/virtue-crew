# Virtue Crew developer and operator guide

## Using Virtue Crew

Virtue Crew is an invite-only app for finding meetup times and staying in touch. **Free Time** uses the time zone set in setup or under **Profile → About You** for weekly hours and one-time windows. When the device zone differs, the app can ask whether to update it. Changing the saved zone keeps the entered weekly clock times and preserves the UTC instants of saved one-time windows and meetup proposals. The **Time Zone** list shows Eastern, Central, Mountain, Arizona, Pacific, Alaska, and Hawaii first, then every other zone.

**Home**, **Meetups**, **Chat**, **Crew**, and **Free Time** are in the navigation on every screen. On windows at least 1024px wide the navigation is down the left side, and on narrower ones it is along the bottom. The member’s photo, labelled **Your Profile**, opens **Profile**: it is at the top on a phone, and at the bottom of the left side beside the member’s name on a computer. It lists **About You**, **Sharing and Privacy**, **Notifications**, and **Account**, then **Help and FAQ**, **About and the Crew Code**, and **What’s New**, followed by **Sign Out**. Admins also see **Admin** there. Each section opens on its own, with a way back to the list, and Back in the browser or on Android returns to it. Leaving a section with unsaved changes, by any of these, asks whether to save or discard them. Links to a section keep working, such as `/profile#notifications`.

**Home** opens on one meetup: a Yes or Maybe that is under way or starts within 24 hours, otherwise the soonest one that needs a reply, then the soonest Yes or Maybe, then the soonest still finding a time. An unconfirmed proposal counts only until its start, and a series counts once, by its next date. The card reads **Up Next · Reply Needed**, **Up Next · Today**, **Up Next**, or **Finding a Time**, and takes **Yes**, **Maybe**, and **No**. After a reply the same meetup stays on the card until the member leaves Home, with a link to the next one. A card under way or within a day also links to the number of meetups that still need a reply. Under the card are **Anyone Free?**, **Plan a Meetup**, and **Call Someone**, which opens `/crew?show=available` and shows how many members are free now. **Your Meetups** lists up to three others, followed by **See All**. Active quick invites, updates to your meetups, private reminders, activity ideas, **Around the Crew**, and the daily tip follow. A member’s own arrival is left out of their **Around the Crew**. From 1024px wide, up to four members free to call are listed above **Around the Crew** in a second column. The crew list refreshes every 30 seconds while Home is visible. Home never shows anyone’s hours or lists someone blocked in either direction.

Setup has eight steps. Free time is one step, where members can add weekly hours or single days, or choose **Skip for Now**. A member who has not accepted the current terms sees them before the app, with links to the Terms of Service and Privacy Policy, **Agree and Continue**, **Sign Out**, and account deletion.

**Crew** lists the other members who are free to call now first, then everyone else. A member counts as free when they turned on **Show when I’m available to call** and their saved free time includes now; Crew never shows their hours. A call button appears for a member who is free and shares a phone number with the viewer, and a message button appears for everyone who isn’t blocked. Selecting a row opens the profile, with any phone number and email shared with the viewer. **Search the Crew** matches names, and **Free to Call** shows only the free members at `/crew?show=available`. The list refreshes every 30 seconds and holds rows in place while one has focus or is being touched. From 1024px wide, members are listed in as many equal columns as fit, read left to right, with the search beside the filters and colored circles behind initials.

Crew members can see meetups and choose an RSVP even with no saved free time. **No saved availability** means there’s no schedule to compare with the proposal. Suggested times fit the organizer’s saved availability for the full meetup and are ranked by how many crew members can attend. **Plan a Meetup** asks what, what day, how long (30 minutes, 1 hour, 2 hours, or **Other** in minutes), what time, and where. The place is under **Where?**; description, welcome note, and repeat are under **More Details**. The one button at the bottom names the chosen time and proposes the meetup. Until a time is chosen it reads **Pick a Time to Continue** and moves to the missing question; changing the day or length clears a time that no longer applies. When creating or rescheduling a meetup, **See nearby dates** shows options up to three days before or after the selected date, and **Pick another time** checks an exact start in the meetup’s planning zone. An organizer with no saved free time types the time directly and can follow **Add My Free Time** to get suggestions. A half-finished form is kept while the organizer stays signed in and does not reload the page, so a trip to **Free Time** does not lose it. It is never written to browser storage. For a one-time meetup outside the saved hours, the organizer can acknowledge they’re available while keeping their saved schedule. The planning zone defaults to the organizer’s saved time zone. Suggestions and confirmed times display in the viewer’s device time zone. Members can change their RSVP until the meetup starts, including after confirmation. Rescheduling on the same planning-zone date keeps Yes replies from members whose saved free time still covers the entire meetup. Other members can reply to the new proposal. When the date changes, everyone can reply again. Calendar exports keep the confirmed UTC instants. Existing weekly schedules and meetup dates retain Las Vegas time after the upgrade.

Choose **Daily** or **Weekly** under **More Details → Repeat** to propose a series in your home time zone, then check the dates under **Review Dates**. Leave the end date blank to continue indefinitely, or choose the last date to include. The local time stays fixed when the clocks change. Skipped times move forward and repeated times use the earlier occurrence.

**Meetups** is one list in date order, grouped into **This Week** (the next seven days, counting today) and **Later**. Each row has a date block, a time line that says *proposed* until the organizer confirms, and one label: **Happening now**, **Proposal time passed**, **Pick a time** (you organize it and it has no time), **Finding a time** (your free time is counted), **Add free time** (it is not), **Reply needed**, **Going**, **Maybe**, or **Can’t make it**. **All**, **Reply Needed**, and **Going** filter the list, and **Going** includes Maybe. Under **Reply Needed**, each row shows whether the time fits your free time and offers Yes, Maybe, and No. A row you reply to stays until you change the filter or leave the page. A meetup that has started no longer takes replies. A virtual meetup keeps **Join call** on its row while the call is open. **Meetup History**, below the list, shows the three most recent past meetups and completed quick invites, and **View all history** opens the **History** tab when there are more. **History** lists all of them, newest first with one entry per series, 20 at a time with **Show more** for older ones. **Anyone Free?** is under the list, followed by unread Crew Chat messages and reminders. From 1024px wide they sit in a column beside the list, which stays in view while the list scrolls.

A meetup’s page shows the type, length, and organizer under the title, then when and where. The time says *proposed* until the organizer confirms, a missing place reads **Place to be decided**, and a virtual meetup says **Online**, with **Join video call** while the call is open. After a reply, a sentence confirms it, and tells a member who hides their name that they appear as **Crew member**. **Calendar** (once confirmed) and **Share** are buttons for the organizer and for anyone who replied Yes or Maybe; otherwise they are in the **⋯** menu, which always has **Copy Link** and, for the organizer or an administrator, **Duplicate Meetup**, **Edit Meetup**, and **Delete Meetup**. **Who’s Coming** lists **Going**, **Maybe**, and **Can’t Make It**. Only the organizer sees how many have not replied, while the time is still proposed. Before there is a time, members see **Help Find a Time**, with a link to Free Time, or **Your Free Time Is Counted**, and the organizer sees the time chooser. Replies and **Who’s Coming** appear once there is a time.

The meetup list shows one entry per series. Open the meetup and choose **View series dates** to browse ahead. After a meetup ends, the next date becomes current. Replying to, sharing, or choosing **Manage this date** on a later date creates that occurrence early. A shared chat bubble always opens the date it names. Past dates keep their own replies and photo galleries, and are listed under **Past Dates** for the series, also 20 at a time.

The crew receives one series invitation. Everyone, including the organizer, replies separately to each date. The organizer confirms each one separately. For a one-time meetup, the organizer starts with a Yes reply and can change it. The organizer’s reply carries forward if the one-time meetup is rescheduled.

When editing, rescheduling, or canceling a recurring meetup, choose **Only this meetup** or **This and following meetups**. Future changes leave dates that have already started in place. Canceling future meetups permanently removes the affected dates and their replies and stops new dates from appearing. Calendar exports add one confirmed meetup at a time. Update or remove external calendar copies manually after changes.

Organizers can choose **Confirm this time** until the scheduled end, even after the meetup starts. This applies to one-time meetups and recurring dates already created. For in-person meetups, organizers can update the **Location name** and **Location address** when confirming. Both appear in the meetup details and calendar exports.

The organizer or an administrator can choose **Duplicate meetup** to open a draft with the title, description, meetup type, location name and address, and duration filled in. Enter a day, choose a time, and choose **Review Meetup** to check the draft before proposing it. The new meetup starts with fresh replies and video call setup.

Choose **Virtual** when creating a video meetup. Confirming the time creates a private Daily call. Open the meetup in Virtue Crew and choose **Join video call** from 15 minutes before the start until one hour after the scheduled end. The organizer receives Daily’s host controls. Members sign in to Virtue Crew to join, and Daily uses their crew display name in the call. Calendar entries link to the meetup page.

For a video call starting in the next 24 hours, choose **Anyone Free? → Virtual**. Posting the invite creates a private one-hour call with the same join window. The invite stays available until the call closes. An in-person quick invite closes at its start time.

Open **Chat** for Crew Chat, Announcements, and your direct messages. Crew Chat and Announcements stay first. Direct conversations follow in order of recent message activity. Active members can read, react, and vote in polls. Only the Operator can post announcements, reply to them, edit their own announcements, or close their announcement polls. Choose **New Message**, or **Send Private Message** on a crew profile, to open a private conversation. Chat history is stored in SQLite. Socket.IO uses the existing app server and public hostname.

On a phone or a narrow window, conversations are in a row above the messages, with **New Message** at its end. From 1024px wide, they are in a list beside the navigation, with **New Message** at its top. Crew Chat and Announcements show a header from 1024px wide. Crew Chat’s header shows how many members the Crew page lists and how many are free to call now, with a link to Crew. At every width, a direct message’s header offers **View Profile**, **Close chat**, and a call button when that member is free and shares a phone number with you. A green dot on a photo means the member is free to call now. Chat checks who is free when you open it or come back to it, and every 30 seconds. If that check fails, or the connection was lost, Chat hides the dots, the free count, and the call button until a new check succeeds.

From 1600px wide, a **Details** panel sits to the right of the messages when there is room for it. In Crew Chat and Announcements it shows up to four members who are free to call now, each with a call button or, when they share no number with you, a message button. Below them are the next two meetups from Home with your reply, and the number of members with a link to Crew. In a direct message it shows that member’s About Me and shared sober date, a **Call** button when they are free and share a phone number with you, and **Profile**. The panel goes away when larger text leaves less room. After a lost connection it loads everything again, and shows nobody as free until the new check succeeds. If part of the panel cannot load, choose **Try again** in that part; the messages keep working.

To close a direct message, open it on a phone or computer and choose **Close chat** (×) in the header. In the wide layout, you can also choose × beside the person’s name in **Direct Messages**. Confirming clears any unsent draft and marks the conversation as read. The chat disappears from your list across devices, and both people keep the full message history. Open it again from **New Message**, a crew profile, or a message link to see that history. A new message from either person returns the chat to the list.

Messages from one person sent within five minutes of each other form a group. A new day, the **New Messages** line, a system message, a reply, or a poll starts a new group. Other members’ groups show their name and the first message’s time above, and their photo beside the last message. Your own groups sit on the right and show only the last message’s time. A direct message shows no names. **Edited** or **Deleted by** and a name appear with the message they describe. Point at a message to see who sent it and the full dates, including when it was edited or deleted; screen readers announce them too. A message from someone else that mentions you or everyone has a colored edge.

Select the name or the photo to open that member’s profile without leaving the conversation. In a direct message, select the photo. On a computer, point at a message to add a reaction, reply, or open **Message actions**, which has the rest, including **Edit** and **Delete**. On a phone, press and hold the message. A Chat reminder is a slim line above the conversation and hides while you type on a small screen.

The message box grows with the text. The **+** inside it, **Chat actions**, has **Create Poll**, **Share a Meetup or Invite**, and **Upload Image** for photos. The round arrow beside it sends. When you scroll up, **Jump to bottom**, a round arrow at the lower right, shows the number of new messages and returns to the latest one.

Chat formats Markdown in sent messages. Type `**bold**`, `*italic*`, `- item` for a list, `> quote`, or `[label](https://example.com)` for a link. Use backticks for inline code or three backticks on their own lines to enclose a code block. The editor shows the original text when you compose or edit a message.

In Crew Chat or when writing an announcement, type `@` and part of a name or public handle. Click a suggestion, or use the arrow keys to highlight one and press Tab or Enter to insert it. Once the list closes, Enter sends the message. You can also type a complete handle directly. Selecting a mention in a sent message opens that member’s profile. Handles come from display names and stay with the member after a name change. Admins can use `@all` to mention the crew.

Use a handle in ordinary message text to notify a member, including inside bold or italic formatting. Handles inside code or a link are part of that code or link.

Crew Chat gets one automatic post a day: the morning roundup at 7:00 am Pacific, with today’s plans, upcoming meetups, and an activity idea. It ends with the day’s **Daily Tip**, a row that opens to the full answer in place. Home switches to the same tip at 7:00 am. The separate daily tip post and the 4:00 pm roundup are off. Earlier tips and roundups stay in the history, and roundups posted next to a separate tip show no tip. To turn either post back on, set `dailyTip` or `afternoonRoundup` to `true` in `chatPosts` in `server/src/daily-content.ts` and release. With `dailyTip` on, new roundups leave the tip out.

Use **Profile → Notifications** (or the final step of setup) to choose which updates this browser or Android app receives. Choose **Turn On the Essentials** for direct messages, mentions, meetup invitations, meetup times to vote on, confirmed meetup updates, and starting-soon reminders without changing any other selections, or customize individual categories. Each device needs its own opt-in. Signing out or resetting a password removes the affected device registrations. A device also stops receiving notifications when its sign-in expires.

Enable **Chat mentions** to receive alerts for your handle and `@all` in either shared channel. **Crew chat** and **Announcements** have their own message alerts and conversation mutes. A mute also stops mentions and reactions from that conversation.

Use **Notification Timing** in Profile or setup to set **Quiet Hours** for this device. Turning Quiet Hours on or off saves automatically, as do changes to the start and end times once both are set and different. The start is included and the end is excluded. An interval such as 10:00 pm to 8:00 am crosses midnight. **Pause Notifications** offers one hour or 24 hours and shows the local resume time. **Resume Now** ends the pause. Alerts due during quiet hours or a pause are skipped. Future meetup reminders are still scheduled, and individual conversation mutes still apply.

Enable **Daily check-in reminders** for two reminders each day in your device’s local time. The defaults are 8:30 am and 6:30 pm. To change them, choose two distinct times under **Daily Check-in**. Completed changes save automatically. If a timing change fails to save, use **Retry timing save**. Virtue Crew updates the notification time zone when you open the app. Check-ins expire after 10 minutes, and each local slot is used once, including during a repeated hour when clocks go back. Turning off the last category or using **Disable all notifications** removes the registration and resets this device’s timing. Finishing setup starts a one-week wait before any notification prompt appears. After that first week, if you have no active notification settings on any device, Virtue Crew can show a weekly prompt to **Turn On the Essentials** (when this device supports it) or **Customize** your settings.

## Run locally

Follow the [local setup instructions](../README.md#run-locally) to build the app and start it with a local SQLite database.

Invited members register with a username and password or use Google when configured. They appear as “Crew member” until they choose a display name. Admins provide a display name when creating a user in **Admin → Developer**.

### Enable Google sign-in

Set `GOOGLE_CLIENT_ID` in the backend process environment to the public **Web application** OAuth client ID from the Virtue Crew Google Cloud project. Add `https://www.virtue-crew.com` to the client’s authorized JavaScript origins. For development, register `http://localhost` and the exact preview origin, including the port, and open that same hostname in the browser. Configure the OAuth app’s branding and audience, and add the accounts that will test it while its publishing status is Testing. The backend verifies ID tokens with Google’s public keys. The integration uses the public client ID and the existing Virtue Crew session cookies.

For Android, create Android OAuth clients in the same Google Cloud project for each package and signing certificate that will sign in. Register `com.virtuecrew.app` with the SHA-1 of the distribution signing certificate, using the Play app signing certificate for Play builds. Register `com.virtuecrew.app.debug` and its debug signing certificate separately for local device tests. Credential Manager requests ID tokens for the same Web application client ID provided by the backend. Use a device or emulator with Google Play services to test.

With an active invitation, accept the terms and choose **Continue with Google**. This creates a Virtue Crew account without a password and opens setup. For an existing account, open **Profile → Account**, enter the current password, choose the Google account, and select **Connect Google**. Google sign-in recognizes the connected account by its Google identifier. Your crew profile, contact sharing, and history stay in place. Members who use Google alone confirm account deletion with that connected Google account. A crew admin can issue a password reset link to let a member recover the same account and set a password.

When `GOOGLE_CLIENT_ID` is absent, password sign-in and invitation links remain available. Before disabling Google sign-in or rolling back to a release without it, arrange password recovery for Google-only members. Keep the same Google Cloud project and OAuth audience configuration across releases and test Android and web against the same backend.

See the [Google Identity Services web setup](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid) and the [Android Credential Manager implementation guide](https://developer.android.com/identity/sign-in/credential-manager-siwg-implementation).

### Enable virtual meetups

Set `DAILY_API_KEY` in the server process environment using your installation’s secret store. Use a Daily domain with its standard `*.daily.co` room URLs and allow the server to reach `https://api.daily.co` over HTTPS. On the GCE installation, pass the key using a protected systemd environment file. Keep the key out of client builds, source control, and test configuration.

Without a working key, the organizer sees a retryable error when confirming a virtual meetup or switching a confirmed in-person meetup to Virtual. The current time, meetup type, and replies are kept if provisioning fails. When a virtual meetup switches to In Person, is rescheduled or deleted (including through organizer account deletion), or is cleared by a full database reset or demo load, the app revokes access and tries to delete its old Daily room. If Daily cleanup fails, the server logs the room names for manual cleanup and the rooms expire one hour after their original scheduled end. Previously issued links can still be used to join until their token expires, for up to five minutes after issuance. Participants already in a call can remain until the room expires.

Posting or rescheduling a virtual quick invite or switching an invite to Virtual also requires a working key. Canceling the invite, switching it to In Person, rescheduling it, deactivating or deleting the organizer, or clearing the database revokes access and attempts to delete the old room.

Before rolling back to a server version without virtual quick invites, cancel active virtual invites while the current version is still running. Older versions cannot maintain their Daily rooms when editing or canceling invites on the retained database.

### Provision or rotate the local root admin

The provisioned root admin is the Operator. Configure the verifier to enable posting in Announcements.

Build the app and configure `HOST`, `PORT`, and `DB_PATH` as shown in the local setup instructions. You can skip the `crew-admin` bootstrap when you provision the root admin. With the app stopped, run the following in PowerShell. Use a long, unique password from a password manager. The CLI prompts without echo and writes a password verifier. Keep the file in your private user directory, outside the checkout and the database directory.

```powershell
$rootAdminDir = Join-Path $env:LOCALAPPDATA 'VirtueCrew'
New-Item -ItemType Directory -Force -Path $rootAdminDir | Out-Null
$env:ROOT_ADMIN_VERIFIER_FILE = Join-Path $rootAdminDir 'root-admin.verifier'
$next = "$env:ROOT_ADMIN_VERIFIER_FILE.new"
node server/dist/admin.js --root-verifier | Set-Content -Encoding Ascii -LiteralPath $next -ErrorAction Stop
if ($LASTEXITCODE -ne 0 -or (Get-Item -LiteralPath $next).Length -eq 0) { throw 'Verifier generation failed.' }
Move-Item -LiteralPath $next -Destination $env:ROOT_ADMIN_VERIFIER_FILE -Force -ErrorAction Stop
npm start
```

Start the app with the same `ROOT_ADMIN_VERIFIER_FILE` path in future shells. Sign in with the password you entered and the username defined by `rootUsername` in [the root admin module](../server/src/root-admin.ts). The account is created on startup, including when SQLite has existing members or is recreated. A restart with the same verifier preserves root sessions. To rotate, stop the app and repeat the verifier generation and restart with a new password. Startup revokes existing root sessions when it sees the new verifier. Keep a protected backup of the verifier alongside your recovery materials.

To connect Google for the root admin, sign in with your operator password and use **Profile → Account → Google sign-in**. Enter the current operator password and confirm **Connect Google**. You can keep signing in with your operator password. Both sign-in methods require the currently provisioned verifier. Rotation revokes root sessions and their pending Google challenges, and the connected Google account stays linked. The root account uses the operator verifier for recovery.

The root admin username is reserved regardless of case. If startup reports a legacy account with that username, back up SQLite and use the [collision recovery procedure](../deploy/gce/README.md#recover-a-legacy-username-collision) before starting again.

### Load the demo crew

Point `DB_PATH` at a disposable local SQLite database and set `$env:DEMO_SCENARIOS = '1'` before starting the app outside production. Sign in as the root admin and select **Admin → Developer → Load Crew demo**. Loading the scenario keeps the operator account and profile, clears all availability, meetups, chat messages, links and sessions, and replaces all other members with demo accounts. Sign back in as the root admin or select a demo account from `demo01` through `demo19` with password `test`. The fixture includes an inactive account, `demo20`, and dates its meetups relative to the next Monday in Las Vegas.

Use **Admin → Developer → Remove seeded data** to clear tracked demo data and stay signed in as the root admin. The result lists demo accounts and meetups retained because of later crew activity. Retained accounts that used the demo password need a reset link from **Admin → Actions**. Older demo loads lack tracking. Use **Reset database** for those only if all crew data can be deleted.

## Run the bundled Android app locally

Use Node 24, JDK 21, the Android SDK platform 36 and current platform-tools (`adb`). Capacitor 8 uses Gradle 8.14.3 and Android Gradle Plugin 8.13.0, with a minimum Android API of 24. The checked-in Gradle wrapper selects the Gradle version. On Windows, make sure `JAVA_HOME` and `ANDROID_HOME` point to your installed JDK and SDK.

Run these PowerShell commands from the repository root. Start with port 38473 free on the host and with an authorized Android device attached. If several devices are attached, select the test device with `adb -s <serial>`.

```powershell
npm ci
npm run build
npm run build:android:debug -w client
$env:VIRTUE_CREW_ANDROID_DEBUG = '1'
npm exec -w client -- cap sync android
Remove-Item Env:VIRTUE_CREW_ANDROID_DEBUG
Push-Location client/android
.\gradlew.bat :app:assembleDebug
Pop-Location
```

Start the backend in a dedicated PowerShell session with a fresh database. The fixture helper creates only fake members, meetups and profile photos. The backend stays up until you stop this process.

```powershell
$androidData = Join-Path (Get-Location) "data/android-$(New-Guid)"
$env:DB_PATH = Join-Path $androidData 'crew.sqlite'
$env:HOST = '127.0.0.1'
$env:PORT = '38473'
$env:NODE_ENV = 'development'
$env:NATIVE_APP_ORIGIN = 'http://localhost'
$env:DEMO_SCENARIOS = '1'
Remove-Item Env:ROOT_ADMIN_VERIFIER_FILE, Env:DAILY_API_KEY, Env:TRUST_PROXY -ErrorAction SilentlyContinue
node -e 'const {openDatabase}=require("./server/dist/database"); const {databaseScenarios}=require("./server/dist/database-scenarios"); (async()=>{ const db=await openDatabase(); try { await db.run(await databaseScenarios()[0].prepare("test")); } finally { await db.onApplicationShutdown(); } })().catch(error=>{ console.error(error); process.exitCode=1; })'
if ($LASTEXITCODE -ne 0) { throw 'Could not create the Android demo database.' }
npm start
```

Check [local health](http://127.0.0.1:38473/api/health), then run these commands once from the repository root. The debug package ID is `com.virtuecrew.app.debug`. If you own an earlier installation of this debug package, use `adb install -r` to replace its APK while keeping its data.

```powershell
adb reverse --no-rebind tcp:38473 tcp:38473
adb install client/android/app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n com.virtuecrew.app.debug/com.virtuecrew.app.MainActivity
```

1. Sign in as `demo01` with password `test`. Force-stop and reopen the debug app. It should open signed in.
2. Use `demo02` with password `test` in a separate browser profile at [the local website](http://127.0.0.1:38473/). Send a message with a photo while the phone is on Chat. The message and photo should appear without a reload. Open Crew and verify the demo portraits load.
3. Open the phone's Meetups list and change a meetup title from a browser session signed in as its organizer or as `demo01`. The title should update on the phone. Copy its link and verify it starts with `https://www.virtue-crew.com/meetups/`. Debug builds also use the public website for invitation and reset links.
4. Return from the Android home screen and use Back to return to an earlier app page. With [Android push delivery](#android-push-delivery) configured, enable a category under **Profile → Notifications**, allow the Android permission, background the app, and trigger an alert from another account. Tapping it should open the corresponding screen. Disable all notifications and verify existing alerts disappear. Without the sender configured, notification settings explain that Android notifications are unavailable.
5. Choose **Sign Out** on **Profile**. Existing Android alerts should disappear, and the app should return to Sign in and stay signed out after reopening.

Stop the backend with Ctrl+C in its dedicated session. If you added the reverse rule for this run, remove it with `adb reverse --remove tcp:38473`.

### Android release configuration

The release app is **Virtue Crew** (`com.virtuecrew.app`). It loads bundled assets at the virtual WebView origin `https://android.virtue-crew.com` and uses `https://www.virtue-crew.com` for API traffic and public links. Reserve the virtual hostname exclusively for the WebView. Serving a website there would give that website the same browser origin as the app.

When enabling the Android client on the HTTPS backend, set `NATIVE_APP_ORIGIN=https://android.virtue-crew.com`. This permits credentialed API and Socket.IO requests from that exact origin. Keep the existing trusted proxy configuration so HTTPS sessions retain the `Secure` flag. Both variants use host-only `HttpOnly; SameSite=Lax` session cookies. The debug-only origin is accepted outside production and the Android debug network policy permits cleartext only to localhost.

For verified Android App Links, set `ANDROID_APP_SHA256_FINGERPRINTS` on the server to the release app signing certificate fingerprint. Use the app signing certificate from Play Console for Play installs. Each fingerprint must contain 32 colon-separated hex bytes, and multiple fingerprints must be separated by commas. The public endpoint at `https://www.virtue-crew.com/.well-known/assetlinks.json` returns the association for `com.virtuecrew.app`. With no fingerprints configured it returns `404`.

Build an unsigned release APK for inspection with the following commands. Gradle checks that the synced web configuration matches the requested build variant.

```powershell
Remove-Item Env:VIRTUE_CREW_ANDROID_DEBUG -ErrorAction SilentlyContinue
npm run build:android -w client
npm exec -w client -- cap sync android
Push-Location client/android
.\gradlew.bat :app:assembleRelease
Pop-Location
```

See the [Android release guide](../client/android/README.md) for the upload bundle, version codes, signing inputs, branding, and Play verification checklist. Signing credentials stay outside the checkout. Production configuration and Play submission are separate from local builds.

## Run with Docker

From the repository root, build one image for the app and API. Generate the changelog from the current checkout before each image build so the Docker context can exclude Git metadata. Use a named volume for the SQLite database so the data survives container replacement. These commands publish the app on the host’s loopback address.

```sh
node scripts/app-version.mts --changelog changelog.json
docker build --tag virtue-crew .
docker volume create virtue-crew-data
docker run --detach --name virtue-crew --publish 127.0.0.1:8080:8080 --mount type=volume,source=virtue-crew-data,target=/data virtue-crew
docker exec --interactive --tty virtue-crew node server/dist/admin.js crew-admin
```

The container listens on `PORT` (default `8080`) and stores the database at `DB_PATH` (default `/data/virtue-crew.sqlite`). Mount a writable persistent volume at the database directory. Reuse that volume on replacement. The health endpoint is `GET /api/health`.

For remote access, place the container behind an HTTPS reverse proxy. With one trusted proxy directly in front of the app, set `TRUST_PROXY=1`, preserve the public `Host` header, and have the proxy set `X-Forwarded-Proto` and `X-Forwarded-For`. Restrict direct access to the container port to that proxy.

### Web Push

Browser notifications require HTTPS or a local loopback address. On iPhone and iPad, open Virtue Crew from its Home Screen icon to enable notifications.

The server generates its Web Push VAPID signing keys on first use and stores them with device registrations in SQLite. Keep the database and its backups private and persistent across releases so browsers can keep their registrations. The server needs outbound HTTPS to the push services used by its browsers. Set `WEB_PUSH_SUBJECT` to your installation’s public HTTPS URL or a `mailto:` contact when hosting a separate installation.

### Android push delivery

Set `FCM_PROJECT_ID` to the Firebase project ID used by the Android app and enable the Firebase Cloud Messaging API in that project. The server uses Google Application Default Credentials with permission to send messages in that project. Prefer the deployment's attached service account. For local development, use a separately managed credential file and point `GOOGLE_APPLICATION_CREDENTIALS` at its path. Keep credentials outside the repository and deployment artifacts. The server needs outbound HTTPS to Firebase Cloud Messaging and the Google credential provider.

Leave `FCM_PROJECT_ID` unset to run without Android push delivery. Web Push uses its existing VAPID keys and does not require Firebase credentials.

## Verify

```sh
npm ci
npm run build
npm test
npx playwright install chromium
npm run test:e2e
```

Playwright runs with two workers. Each test gets its own temporary database and server. Use `npm run test:e2e -- --workers=1` for a serial run. The suite exercises invite redemption, phone and area privacy, overlapping availability, meetup proposals and RSVP editing, and confirmation. It restarts the production server and checks the saved session, profile, and confirmed meetup. The virtual meetup browser check uses a mocked join response. The API suite mocks Daily room and token requests and needs no provider credentials. CI runs the suite against the extracted Node.js 24 release archive and installs Playwright's Chromium headless shell using the browser libraries already on the Ubuntu 24.04 runner.

CI also runs `npm run upshot -- plans check` to validate the planning index and plans in `docs/plans/`; the pinned Upshot command needs Node.js 24 and network access to GitHub. Pull requests that change only files listed in `scripts/docs-only.mjs`, including the planning index and plans, still validate commit subjects and report the aggregate CI check. CI runs unit and release tests for other changes and for every push to `master` or a `release/*` branch, including documentation changes that update the embedded version and changelog.

Pull requests into a `release/*` branch and pushes to it run the same CI jobs as `master`, except the deployment. Only a push to `master` deploys. Protect a release branch like `master`: require **Semantic commits** and an up-to-date branch, and block force pushes and deletion.

See the [GCE deployment runbook](../deploy/gce/README.md) for production setup and operations.

## App version

CI starts at `1.0.0` on master commit `ae0e9c49896758733c343ac07ada6fa55264b86f`. Each first-parent integration after that commit bumps the version once. CI reads the newly integrated commits and applies the strongest change. An exclamation mark before the subject colon or a `BREAKING CHANGE` or `BREAKING-CHANGE` footer bumps the major version. A `feat` subject bumps the minor version. Other changes bump the patch version. Merge commit subjects are ignored. For a squash merge, the squashed commit message determines the bump.

PR builds calculate from GitHub's test merge and append `-pr.<number>`. The eventual master version depends on the history and commit messages that land. CI embeds the version in the same artifact it tests and deploys. Local and Docker builds default to `2.1.0-dev` using the root package version. The sign-in page and each Admin section show the embedded version.

A release branch counts its own integrations, so its version goes up with each merge and is not the version of the release. `release/2.1` had already reached `2.6.0` when its last feature merged. The rollout merges the whole branch into `master` at once, which is one integration, so `master` goes from its last `2.0` version straight to `2.1.0`.

Before a rollout, set the version of the release in `package.json`, `client/package.json`, `server/package.json`, and `package-lock.json`. Then check that the build of the pull request into `master` has the same version with `-pr.<number>` after it. A feature that reaches `master` first makes the release one minor version higher.

Signed-in members can select **What’s New**, which shows the version, on **Profile** to open the changelog. The same history appears under **Admin → Changelog**. Releases appear newest first, with the integration’s commit date and every newly included non-merge commit subject. Version `1.0.0` includes the non-merge history through the baseline commit.

## Logo and app icons

`client/assets/virtue-crew-mark.svg` is the one source for the logo. The app draws it beside its name, and two scripts make every icon from it:

```sh
node scripts/install-icons.mts
node scripts/android-icons.mts
```

The first writes `client/public/icons/`: the browser tab, iPhone, install, and notification icons. The second writes the Android launcher, splash, and notification icons, which members get with the next Android app release. Neither runs during a build, so commit the results. Running them again without a change to the logo changes no file.

The icon files keep their names. When a picture changes, raise the `?v=` number after the icon addresses in `client/public/manifest.webmanifest` and `client/index.html`, because Chrome offers an installed app a new icon only when its entry in the manifest changes. An app that is already installed can keep the old icon for a while.

## UI Copy

Use title case for UI headings, navigation labels, and links that repeat those labels (for example, **Free Time**).
