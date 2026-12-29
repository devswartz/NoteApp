# App Store Connect: App Privacy answers

Answer sheet for the App Privacy questionnaire (App Store Connect → the app → App Privacy). Based on the code as of 29 December 2026 (server at v1.5.127; the App Store apps are the native ones, `apps/apple` on the `rewrite/native` branch); the user-facing policy is `legal/privacy.md`, served at `/privacy`. Re-check both when a feature changes what is stored or sent.

Privacy Policy URL: `https://app.notiveloapp.com/privacy`

## Why not "Data Not Collected"

Apple counts data as "collected" when it leaves the device and is kept longer than needed to answer the request in real time. Notivelo is a synced service: accounts (name, email, password hash) and all notes, tasks, comments and uploads are stored on the operator's servers (a database, and Cloudflare storage for uploaded files and encrypted backup copies; see `legal/privacy.md`) so they sync between devices and can be shared with other people. That is collection, even though it is only used to run the app, so "Data Not Collected" would be wrong. What is genuinely only on the device is not declared: the Face ID / Touch ID app lock (the check is done by iOS; the app only gets success or failure, `apps/apple/Sources/Shared/AppLock.swift`), local preferences, the offline copy of pages and tasks, and the Share Extension queue and Today widget snapshot in the App Group (`apps/apple/Extensions/Shared/SharedStore.swift`).

## Global answers

- Do you or your third-party partners collect data from this app? **Yes**
- Tracking (any data type): **No.** No advertising, no data brokers, no SDKs that track, no linking with third-party data. Do not register the app for ATT; no `NSUserTrackingUsageDescription` is needed.
- Third parties (`legal/privacy.md`, "Third parties"): Amazon SES (email), Cloudflare (proxy, bot check on sign-up and recovery, storage), Apple/Google/Microsoft/browser push services, Have I Been Pwned (first five characters of a password hash), Microsoft (opt-in OneNote import) and an AI assistant only when the user connects one. None of them is an advertising or tracking SDK in the app. Cloudflare's policy wording says it also uses bot-check data to improve its bot detection.

## Data types to declare

For every type below: **Linked to the user: Yes. Used for tracking: No.**

| Apple category → data type | What it is in Notivelo | Purposes | Source |
|---|---|---|---|
| Contact Info → **Name** | Display name on the account, shown to workspace members and people on shared pages | App Functionality | `users.name`, `server/routes/auth.ts` (`PATCH /me`) |
| Contact Info → **Email Address** | Sign-in, confirmation, password reset, invitations, reminder and digest emails (sent via Amazon SES) | App Functionality | `users.email`, `server/mail.ts`, `server/reminders/email.ts` |
| User Content → **Photos or Videos** | Images the user uploads into pages (picked with the system picker, so no photo library permission is requested, or taken with the camera from "Take a photo" on iPhone and iPad) | App Functionality | `server/routes/files.ts` (`SAFE_TYPES`) |
| User Content → **Audio Data** | Audio files the user attaches to pages, stored on the server like other uploads. The app does not record from the microphone; declared because the uploaded files are kept | App Functionality | `server/routes/files.ts` |
| User Content → **Other User Content** | Notes/pages and their version history, tasks, comments, tags, templates, other uploaded files, OneNote and workspace imports, text shared in through the Share Extension | App Functionality | `server/migrations/*.sql`, `server/versions.ts`, `server/onenote.ts`, `server/export.ts` |
| User Content → **Customer Support** | The "Send feedback" message, emailed to the admins with name, email, user ID, app version, platform and user agent | App Functionality | `apps/apple/Sources/Shared/Shell/Feedback.swift`, `server/routes/feedback.ts` |
| Identifiers → **User ID** | Internal account ID; also attached to error reports and feedback | App Functionality | `users.id`, `server/routes/clientErrors.ts` |
| Diagnostics → **Crash Data** | Native apps: MetricKit crash diagnostics, up to five kept on the device until signed in, then sent with the app version. Web: uncaught errors. Logged only, not stored in the DB | App Functionality | `apps/apple/Sources/Shared/ErrorReports.swift`, `src/lib/errorReporting.ts`, `server/routes/clientErrors.ts` |

Notes on the choices:

- **Purposes.** Everything is "App Functionality". Error reports are used only to find and fix bugs, which Apple puts under App Functionality; there is no Analytics, Product Personalization, Developer's Advertising or Third-Party Advertising use. If Apple's reviewer pushes back on emails, reminder and digest mails are transactional and opt-in, so App Functionality still fits; declare "Developer's Communications" only if marketing or newsletter mail is ever added.
- **Diagnostics → Crash Data** is declared as Linked because the report carries the user ID when signed in. "Performance Data" and "Other Diagnostic Data" are not collected (request timings are only aggregate counters in memory, `server/requests.ts`).
- **Push tokens** (APNs device tokens, `device_tokens`) are not declared as Device ID: Apple's Device ID means a device-level identifier such as the advertising identifier, and the push token is only used to deliver the user's own notifications.
- **Session user agent and time zone** are stored (`refresh_tokens.user_agent`, `notification_settings.time_zone`) only to show signed-in devices and time reminders; Apple has no data type for them and they are covered by App Functionality above. If you prefer to be maximal, add Other Data → Other Data Types (App Functionality, Linked).

## Not collected (answer "No" / leave unticked)

- Health & Fitness, Financial Info, Location (precise or coarse), Sensitive Info, Contacts, Browsing History, Purchases.
- Contact Info → Phone Number, Physical Address, Other User Contact Info.
- User Content → Emails or Text Messages, Gameplay Content.
- Search History: search terms answer the request and are not stored or logged (`server/requests.ts` strips query strings from the access log).
- Usage Data (Product Interaction, Advertising Data, Other Usage Data): no analytics SDK. The workspace activity feed records who changed what, but as user-visible content of the workspace, not usage analytics. **Open question for the owner:** since this answer was first written, the server records one entry per account per day of use (a scrambled account ID, no detail of what was done, deleted after 400 days) to count daily users. Decide whether that needs Usage Data → Product Interaction (Analytics purpose).
- Identifiers → Device ID: no IDFA, IDFV or similar is read.
- IP address: there is no App Privacy data type ticked for it. The app server does not write it to its database or logs (memory only, up to 30 days), but the sign-in service logs a shortened address and keeps a scrambled form for about a day, and locked-notes warning emails include it. Details: `legal/privacy.md`, "IP addresses and device names".
- Biometrics: never leave the device.

## Before submitting

- Privacy manifests of the native apps: `apps/apple/Resources/PrivacyInfo.xcprivacy` (iOS and Mac app), `apps/apple/Extensions/ShareExtension/PrivacyInfo.xcprivacy` and `apps/apple/Extensions/TodayWidget/PrivacyInfo.xcprivacy`. Each sets `NSPrivacyTracking` false with no tracking domains; every type is linked, not tracking, App Functionality. Required-reason APIs: the app declares UserDefaults (`CA92.1`, `1C8F.1`), file timestamps (`C617.1`) and system boot time (`35F9.1`); the extensions declare UserDefaults `1C8F.1`.
- **The manifests do not agree with each other.** The app's declares five types (Name, Email Address, User ID, Photos or Videos, Other User Content); the two extensions' declare the eight in the table above (also Audio Data, Customer Support, Crash Data), although the app sends feedback and crash reports and can upload audio. Fix the app manifest or the table, and check what is entered in App Store Connect.
- The native apps use no third-party SDKs with their own manifests (their dependency is the local `NotiveloCore` package).
- Confirm the privacy policy URL loads in production and the contact inbox in it is read.
