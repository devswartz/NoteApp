<!--
Owner checklist (this comment is not shown to users):
- [ ] Have a lawyer review this. It is a plain-English text, not legal advice. The owner approved this version on 28 December 2026; the review follows soon after publishing. The app is offered worldwide, so the review should cover that.
- [ ] Lawyer review: the "Connected apps and AI assistants" section (added 13 Nov 2026 for the ChatGPT Directory submission).
- [ ] Lawyer review: the parts new on 28 Dec 2026: "Your Notivelo account", "IP addresses and device names", "Cookies", the longer third-party list, backups and "Deleting your data".
- [ ] Confirm the contact inbox exists and is read: {{CONTACT_EMAIL}} defaults to support@notiveloapp.com and {{OPERATOR_NAME}} to "Notivelo" (src/pages/Legal.tsx); LEGAL_CONTACT_EMAIL and LEGAL_OPERATOR_NAME on the server override them.
- [ ] Re-check this page, and docs/app-store-privacy.md, whenever a feature changes what is stored or sent (new third party, new upload type, analytics, sharing changes, backups, deletion), then update "Last updated".
- Edit freely: headings (#), paragraphs, lists (- or 1.), links [text](url), **bold**, *italic*. No HTML.
-->

# Privacy Policy

Last updated: 29 December 2026

{{APP_NAME}} is a notes and tasks app. It is run by {{OPERATOR_NAME}} ("we", "us"), who run it from servers in the United States; files and images you upload are kept in storage we rent from Cloudflare (see "Third parties"). This page explains what information the app keeps about you, where it goes and what we do with it. We have tried to keep it short and plain.

## The short version

- Your account and your notes are stored on our servers, and the files and images you upload in storage we rent from Cloudflare, so they can sync between your devices and be shared with the people you choose.
- We do **not** show ads, we do **not** track you across other apps or websites, and we do **not** sell or rent your data to anyone.
- The app has no analytics or advertising tools built in.
- Signing in uses cookies, and our sign-in service and the network in front of our servers handle your IP address. The details are below.
- Our servers are in the United States. If you use {{APP_NAME}} from another country, your data is sent to, stored and processed in the United States. Uploaded files and images are kept in storage we rent from Cloudflare, currently in eastern North America; we do not promise a particular country for them.

## Your Notivelo account

You sign in to {{APP_NAME}} with a Notivelo account. The account is kept by a separate sign-in service that we also run. It holds your sign-in details; {{APP_NAME}} holds your notes. The same account can also be used to sign in to other apps we run.

This page covers {{APP_NAME}} (notes and tasks) and the Notivelo account. Other apps that you open with the same account keep their own content, which this page does not describe.

## What we keep about you

- **Account details:** your name, your email address, a colour used for your initials in the app, and a hashed version of your password (we never store the password itself). We also note when your account was created, when you confirmed your email address and, for accounts created on the sign-up page, that you confirmed you are old enough. If you set up extra sign-in protection, the sign-in service keeps what it needs for that, such as recovery codes in hashed form.
- **Your content:** the workspaces, notebooks, sections, pages, tasks, comments, tags, teams, saved task views and templates you create, and the files and images you upload.
- **Version history:** earlier versions of each page, with who last edited it, so a page can be restored.
- **Activity and notifications:** a record of who changed what in a workspace (for example "Sam completed a task"), and the in-app notifications you receive, such as mentions, replies and task assignments.
- **Sign-in sessions:** a record of each device you are signed in on, so you can stay signed in. We store a scrambled (hashed) version of the session token, when it was created and expires, and the name your browser or app reports about itself (its "user agent"). The sign-in service keeps the same kind of record, and also which of our apps you have used and when.
- **Reminder and notification settings:** your time zone, reminder times, quiet hours, and whether email reminders and the daily digest are on.
- **Push notification addresses:** if you allow notifications, your browser or device gives us an address (a push subscription or device token) so we can send reminders to it. We keep the device or browser name with it.
- **Locked notes:** if you lock pages, we keep what is needed to check your locked-notes password and a list of the devices you allowed to unlock them with a fingerprint or face. The key for that stays on the device.
- **Calendar feed:** if you turn on the calendar feed, we keep a scrambled version of its private link.
- **Usage count:** to count how many people use the app each day, we record one entry per day for each account that used it. The entry holds a scrambled form of the account ID, not the ID itself, and no detail of what you did. Entries are deleted after 400 days.

## IP addresses and device names

Your IP address is the number your internet connection uses. This is where it goes:

- **The network in front of our servers (Cloudflare)** carries every request and so sees your IP address and browser details. See "Third parties".
- **The {{APP_NAME}} app server** (the app itself, not our public website, see below) does not write your IP address to its database or its logs. It holds it in memory to limit repeated attempts and other abuse. After a successful password sign-in it can remember the address together with the email address, in memory only, for up to 30 days or until the server restarts.
- **The sign-in service** writes a shortened IP address (with the last part removed) to its log when you sign in or approve an app, and in security alerts. To limit repeated sign-up, sign-in and recovery attempts, it also keeps a scrambled form of your IP address in its database for about a day. That form is not anonymous: with effort it could be worked back to the address.
- **Our public website (notiveloapp.com)**, where the app is presented and downloaded, is separate from the app. Its web server logs the full IP address and browser details of each visitor. Entries are deleted after about 30 days. Copies of that log can also remain in backups of the server for up to about 5 months after that, and a copy saved by hand can stay longer.
- **Sign-up and password recovery** include a check that you are not a bot. For that check your IP address is sent to Cloudflare.
- **Locked notes security emails:** if someone enters the wrong locked-notes password several times in a row, or that password is changed, we email you. The email includes the IP address and the browser or device name the request came from, so you can tell whether it was you. Like all our email, it passes through our email provider.
- **Device names (user agents)** are kept with sign-in sessions and push addresses, as described above, and appear in error reports and feedback.

## What we do not keep

- We do not collect your location, contacts, browsing history or advertising identifiers.
- Search terms are used to answer your search and are not stored.

## Sharing and who can see your content

- **Workspaces:** content in a workspace is visible to its members according to their role. Members can see each other's names, email addresses and colours. Private notebooks are visible only to you and the people you share them with.
- **Shared pages:** you can share a single page with someone, including someone outside your workspace, and let them view it or edit it. They see that page only, not the rest of the workspace. Inviting someone by email sends them an invitation link.
- **What people on a shared page see:** everyone who can open a shared page sees the names and colours of the others who can open it, for example on avatars and while editing together. People who manage a page's sharing also see the email addresses of those it is shared with.
- **Tasks on shared pages:** people with edit access can create, complete, edit and delete the tasks on that page, and can assign them to anyone who can open the page. A task assigned to you appears in your own task list and can trigger reminders to you, even if you are not a member of that workspace.
- **Edits are kept:** changes made by anyone on a page, including people outside the workspace, are kept in that page's version history.
- **Removing a share:** when a page stops being shared with someone, they lose access to it and are unassigned from its tasks.
- **Workspace export:** workspace owners and admins can download a copy of a whole workspace, which includes content written by its members.
- **Export my data:** the copy you can download of your own data (see below) contains only what you can see in the app. It can include pages and comments written by others in your workspaces and on pages shared with you.
- **Task webhooks:** someone in a workspace can set up a connection that sends task changes (such as a task being created or completed) to a web address they choose. It sends only tasks that person can see, and never tasks on locked pages. We keep a record of each delivery for 30 days.
- **Us:** the people who run the servers can technically access the database and uploaded files, because they run the service. We will only look at your content when needed to keep the service running, to deal with abuse, or if the law requires it.

**Uploaded files and images** open only for people who can open the page or workspace they belong to, including people a page is shared with. The app shows them through links that are signed for you and stop working after at most 12 hours. If you copy such a link, it opens only that one file, only until it expires, and only while you still have access. An older or copied file address opened in a browser asks you to sign in first, and then checks that you may see the file.

## Connected apps and AI assistants

You can connect an AI assistant, such as ChatGPT, to your {{APP_NAME}} account. Nothing is connected unless you sign in and allow it on our consent page, which shows what the app is asking for.

- **What it can do:** with "read" permission, the assistant can list and search your workspaces, notebooks, sections and pages, read pages and read tasks. With "edit" permission it can also create pages, add to or rewrite text on a page, and create, update, move and delete tasks. A task it deletes goes to the Trash for 60 days and can be restored. It cannot delete pages, sections or notebooks. If you also give the assistant access to other apps we run, it can read and change your content in those apps too, which can include deleting items there; the consent page shows what is asked. It acts only as you, so it sees only what you can see. It never sees locked pages, not even their titles, or the tasks on them.
- **When it acts:** the assistant reads or changes your notes only when you ask it to in a conversation. Changes it makes show in the page's activity as made through that app, and a page keeps a version from before each change so you can restore it.
- **What the assistant's maker receives:** the notes and tasks the assistant reads or writes are sent to that app's provider (for ChatGPT, OpenAI) as part of your conversation, and are handled under that provider's own privacy policy, not this one.
- **What we keep:** the app's name and web address as it reports them, which permissions you gave, when you connected it and last used it, and scrambled (hashed) versions of its access tokens. Our server log records which tool was used, by which app and account, but not the content.
- **Disconnecting:** go to **Settings → Connected apps** and choose Disconnect. The app's access stops at once.

## What we do with it

- Run the app: show you your notes and tasks, sync them between your devices and share them with the people you choose.
- Send you the email and notifications described below.
- Keep the service secure: rate limiting, blocking abuse and investigating faults.
- Fix bugs, using the error reports described below.
- Count how many people use the app, using the daily usage count described above.

We use your data only to provide {{APP_NAME}} to you. We do not use it for advertising, profiling or tracking, and we do not sell it.

## Email we send

We send email only for things you do or that happen in your account: email address confirmation, password reset links, account deletion notices, security notices, workspace and page invitations, task reminders and the daily digest if you have turned them on. Mail is sent through Amazon Web Services' email service (Amazon SES), which therefore handles your email address and the message, including task titles in reminders. Mail about your Notivelo account first passes through a mail server of our own, whose log keeps the address each message was sent to.

## Notifications

- **Push notifications:** reminders and notifications sent to your phone, computer or browser go through the push service of your device or browser: Apple (iPhone, iPad, Mac and Safari), Google (Android and Chrome), Microsoft (Windows) or your browser's maker. The notification text, such as a task title, passes through that service.
- **Calendar feed:** if you turn it on, your tasks with due dates are available at a private link that your calendar app reads. Anyone with that link can see those tasks, so you can reset the link at any time.

## Error reports and feedback

- **Error reports:** when something breaks in the app, it sends us the error details: the error message and where in the code it happened, the app version, the page address without any query, your browser or device name, and your account ID if you are signed in. It does not read or send your notes. Reports are written to our server log and not stored in the database.
- **Feedback:** if you use "Send feedback" in the app, your message is emailed to the people who run this server, together with your name, email address, account ID, workspace ID, app version, platform, browser or device name, and the page you were on. A short record of it (without the message, if the email was delivered) is written to our server log.

## On your device

Some things stay only on your device and are never sent to us:

- **App lock:** if you turn on Face ID, Touch ID or fingerprint unlock in the iPhone, iPad, Mac or Android app, the check is done entirely by your device. We never receive your fingerprint, face data or any biometric information; the app only learns whether the unlock succeeded.
- **Offline copy:** the app keeps a copy of your recent pages, tasks and workspace lists on your device so they open quickly and work offline. In the mobile and desktop apps your sign-in token is kept in your device's secure storage. These are removed when you sign out.
- **Crash details:** if the iPhone, iPad or Mac app crashes, the technical details are kept on the device and sent to us as an error report the next time you open the app signed in.
- **Preferences:** settings such as the theme, which parts of the notes tree are open and the last workspace you used are kept in your browser or app storage.
- **Share to {{APP_NAME}} (iPhone and iPad) and the widget (iPhone, iPad and Android):** text or a link you share to the app from another app is held on your device until the app opens and saves it to your account as a task or note. The Today widget shows tasks from a copy kept on your device; with app lock on, it shows only a count.
- **Reminders on desktop and mobile** may be scheduled as local notifications by your device.

## Cookies

We use cookies only to sign you in and to keep that secure. We set no advertising or analytics cookies.

- **While you sign in, sign up or recover your password:** short-lived cookies remember the step you are on and protect the forms. They last from about 10 minutes to 2 hours.
- **After you sign in:** one cookie from the sign-in service keeps you signed in to your Notivelo account. It lasts 30 days and is renewed while you keep using it. On the web, {{APP_NAME}} sets its own sign-in cookie and a security cookie with it, which last up to 90 days. They are removed when you sign out.
- **During a OneNote import, or when you connect another of our apps to an AI assistant:** one security cookie that expires within 10 minutes.
- **Cloudflare:** the bot check on sign-up and password recovery is run by Cloudflare and stores a small item in your browser's storage on Cloudflare's own address. Cloudflare, which carries our traffic, may also set cookies of its own for security.

Without the sign-in cookies you cannot sign in.

## Third parties

We do not share your data with anyone except the services we need to run the app:

- **Cloudflare**, which sits in front of our servers and carries all traffic to and from them as a proxy, and so sees your IP address and the requests you make. It keeps its own records of that traffic for a time that it sets. Cloudflare also runs the bot check on sign-up and password recovery, for which it receives your IP address and details of your browser; it uses that information to provide the check and, as it explains in its [Turnstile privacy policy](https://www.cloudflare.com/turnstile-privacy-policy/), to improve its bot detection. We also rent storage from Cloudflare: for the app downloads and updates, for encrypted copies of our backups, and for the files and images you upload. The storage for uploaded files is currently in eastern North America; that is where it was set up, not a promise that the files stay in one country. Cloudflare handles traffic under its own [privacy policy](https://www.cloudflare.com/privacypolicy/).
- **Amazon Web Services (Amazon SES)**, which delivers our email.
- **Apple, Google, Microsoft and your browser's push service**, only to deliver push notifications.
- **Have I Been Pwned**, a service that knows which passwords have appeared in data leaks. When you set or change a password, we check it there. Only the first five characters of a scrambled form of the password are sent, never the password, your email address or your IP address. It is not used when you sign in.
- **Microsoft**, only if you choose to import from OneNote. You sign in with Microsoft directly and allow read access to your OneNote notebooks. We use that access only for the import; it is held in memory for at most an hour, never stored, and discarded when the import finishes.
- **App updates:** the desktop apps and the Android app you download from us check our download address, which is hosted by Cloudflare, for new versions and download them from there. The App Store versions ask Apple which version is current. Only your IP address and the app's version or name are sent, no account information. Older versions of the desktop app check GitHub instead.
- **The AI assistant you connect**, if you connect one (see "Connected apps and AI assistants").
- **Authorities**, if the law requires it.

Our own servers are in the United States, and that is where your account and notes are stored and processed. The files and images you upload are stored in the storage we rent from Cloudflare. That storage is currently in eastern North America, and we do not promise a particular country for it. Backup copies of them are kept on our own servers and, encrypted, in separate storage we rent from Cloudflare. The companies listed above work for us under their own terms and may handle or store the data they receive in other countries: Cloudflare carries traffic through data centres around the world, close to where you are; Apple, Google and Microsoft deliver notifications through their own networks; and an AI assistant you connect is run by its provider wherever that provider works. Email about your Notivelo account is sent through Amazon's service in the United States.

## How long we keep it

- Your account and content are kept until you delete them or delete your account.
- Deleting a page, section, notebook or task moves it to the Trash, where it stays for 60 days and can be restored by the people who could see it; after that it is removed automatically. "Delete forever" in the Trash removes it straight away, together with the files and images that were uploaded to it, unless the same file is still used somewhere else, for example on a copy of the page. When a page, section or notebook is instead removed automatically after the 60 days, its files stay stored. Removing a picture or attachment from a page does not delete the file: it stays stored, and at present there is no way to delete a single file. An upload that was started but never finished also stays stored, with no time limit at present. Deleting a workspace removes its files. A file stays if a page somewhere else still shows it, or if its exact content is also used somewhere else. Deleting a template removes its own copies of files; pages made from it have their own copies and keep them. Files left stored when their page was removed are deleted with the workspace they came from, or with the account of the person who uploaded them, whichever comes first, unless another page still shows them. Files left stored before 29 December 2026 are not linked to a workspace any more. They stay until the uploader's account is deleted, or with no time limit at present if that account was deleted first. A file kept because another page uses it opens only for people who can open a page that shows it. Having uploaded it is not enough. In rare cases a file is kept a little longer while we check whether it is still used. When your account is deleted, the private notebooks that only you can open are removed, including anything in their Trash, and so are your private templates, with the files in them. A notebook you shared with other people stays for them.
- Page version history keeps every version from the last 24 hours, then one an hour for a week, then one a day, up to 200 versions per page. It is deleted with the page.
- Sign-in sessions end if they go unused for a time (between 30 and 60 days, depending on the app and how you signed in), and web sessions end after 90 days at the latest. They are removed when they expire, or within about 7 days after you sign out. The sign-in service keeps the record of an ended session, with its device name, for a further 30 days.
- The activity record of a workspace (who changed what) has no fixed time limit. It is kept as long as the notebook or workspace it belongs to.
- An AI assistant's access expires if it is not used for 30 days.
- Email confirmation and other one-time links expire and are then deleted. Records of which reminders were sent are deleted after 30 days.
- Mail waiting to be sent about your Notivelo account is kept, with your address, for 7 days after it is sent. The log of our own mail server keeps the address each message went to, and has no fixed time limit.
- Server logs (including error reports, which carry your account ID, feedback records and request IDs) are limited by size, not by time: the oldest entries are removed as new ones are written. We cannot promise a fixed number of days. Copies of these logs can also remain in backups of a whole server for up to about 5 months after that, and a copy saved by hand can stay longer.
- **Backups:** our databases, for {{APP_NAME}} and for the sign-in service, are backed up every day on a schedule, and we keep daily, weekly and monthly copies on our own hardware. Some of these are copies of a whole server, kept for up to about 5 months. Copies of the databases are also sent, encrypted, to storage we rent from Cloudflare, where monthly copies are kept for up to 6 months. Backups are used only to restore the service after a failure. This means deleted data, including deleted notes and deleted accounts, can remain in scheduled backups for up to about 7 months before it ages out. We do not go into backups to remove single accounts. Besides the scheduled backups, we sometimes make a one-off copy by hand, of a database or of uploaded files, for example before a large change. Those copies are not removed on a schedule and can be kept longer. Files and images you upload are backed up every day as well. A deleted file is normally gone from those backups within about 6 months, but it can stay longer, for example if the backup is paused or many files disappear at once. If we ever have to restore from a backup, data deleted after that backup was made could come back until we delete it again.

## Deleting your data

You can delete your account in **Settings → Profile → Delete account**. This opens the Notivelo account page, [id.notiveloapp.com/account](https://id.notiveloapp.com/account), where you sign in again and confirm. You can also go to that page directly.

- **What it covers:** this deletes your whole Notivelo account: your sign-in, your {{APP_NAME}} data and your data in every other app we run that you use with the account.
- **30-day waiting period:** you are signed out everywhere, within about 15 minutes, and we email you a link to cancel. If you do not cancel, the account is deleted when the 30 days are over. Until then your data is still stored.
- **Organizations:** if you are the only owner of an organization that has other active members, you must first make someone else an owner.
- **What {{APP_NAME}} deletes after the 30 days:** your profile, the private notebooks that only you can open and your private templates, with the files in them, files you uploaded that were left stored when their page was removed, unless another page still uses them, your private tasks, your sign-in sessions, push addresses, reminder settings, calendar feed, connected AI assistants and the page shares you hold. A workspace you own is deleted only if nobody else is in it. Its files are deleted with it, except a file that a page in another workspace still shows. A page you shared on its own, in a notebook that only you can open, is removed with that notebook.
- **What stays for other people:** workspaces that other people are in stay for them. If you were the only owner, another person becomes the owner: an admin, or else the member who has been in the workspace longest. If only viewers are left, the workspace stays for them without an owner. A notebook you shared with other people stays for them. If nobody else could manage a notebook you shared, the people you gave edit access by name can manage it from then on. If there are none, an owner or admin of the workspace can take it over. Things you created in shared places, such as pages, comments and tasks in a workspace, stay there and are shown as written by a deleted user. Files and images you uploaded to shared places stay there too; tasks assigned to you become unassigned. A team workspace whose organization is closed is deleted 30 days after it closes. Its files are deleted with it, including files left stored from removed pages, except a file that a page in another workspace still shows.
- **What we keep after the deletion:** not everything is erased. We keep a record that the account existed and was deleted, with its internal ID, its dates and the note that you confirmed your age; a scrambled fingerprint of your email address, which someone who already knows the address could match; and security audit entries, which hold IDs and codes, not content. If your address is on our do-not-mail list, for example because mail to it bounced, it stays on that list.
- When the account is deleted, the sign-in service removes your email address from your account, your past address changes and the invitations you accepted. In rare cases an invitation that was never accepted can still contain it, with no time limit. The sign-in service's list of sent mail can hold it for 7 days after sending. The log of our mail server also keeps the addresses that mail was sent to, and has no fixed time limit.
- **Backups:** deleted data, including what was in the Trash, can remain in scheduled backups for up to about 7 months after the deletion; uploaded files can stay longer, and so can a one-off copy made by hand (see "How long we keep it"). A deletion is not a promise that every copy is gone on that day.

You can also email us at {{CONTACT_EMAIL}} to ask for a copy of your data, to have it corrected, or to have it deleted.

## Getting a copy of your data

Anyone signed in can download their own data from **Settings → Profile → Export my data**. You get a zip file with:

- your account profile and the workspaces you belong to,
- every page you can open, in each workspace, as Markdown files, with the files you uploaded and can still open,
- the tasks you created or that are assigned to you,
- the comments you wrote,
- your notification settings (without the private push addresses and tokens).

It contains only what you can see in the app today: nothing from other people's private notebooks or from workspaces you are not in. Pages shared with you on their own come without the names of their workspace or notebook. To protect the server, you can export a few times a day.

Workspace owners and admins can also export a whole workspace as a zip file. You can always ask us for a copy of your data at {{CONTACT_EMAIL}}.

## Security

Passwords are hashed, connections use HTTPS, sign-in attempts are rate limited, session tokens are stored only in hashed form and uploaded files are only served through signed, expiring links to people who may see them. New passwords are checked against known leaked passwords. No system is perfectly secure, so please use a strong, unique password.

## Children

{{APP_NAME}} is not meant for anyone under 16, and we do not knowingly collect their data. When you create an account you are asked to confirm that you are at least 16.

## Changes

If we change this policy in a way that matters, we will update the date above and, for big changes, tell you in the app or by email.

## Contact

Questions or requests about your data: {{CONTACT_EMAIL}}.
