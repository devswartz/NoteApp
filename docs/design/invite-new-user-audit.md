# Audit: inviting someone who has no account (2026-12-10)

Research only, no code changed. Traced on `origin/main` at `c0b0c8b0` (server, web app in `src/`) and
`origin/rewrite/native` at `415d4b44` (Apple, Android, Windows apps). Public DNS was read with `nslookup` against
1.1.1.1. The only requests to live hosts were anonymous GETs of public files: the AASA, assetlinks and
windows-app-web-link on app.notiveloapp.com, and the OIDC discovery document on id.notiveloapp.com. No server, database,
secret or account was touched, and no email was sent.

## Short answers

**(1) Does an invite link take someone with no account through sign-up and into the workspace?**
**On the web, yes, as long as they use the password sign-up form, open the confirmation email, and finish in the same
browser.** Then they land in `/w/<workspace>`. There are three catches:

- **The confirmation email is required.** Without it they are stuck on "Check your email". The invite link doesn't
  count as proof of the address (on purpose, `server/verification.ts:14-15`).
- **"Sign in with Notivelo account" (the identity service) leads nowhere for a new person.** Nothing in this repo or
  in the core's public metadata shows a way to sign up at id.notiveloapp.com. core-v1 holds an import of 5 users
  (`docs/design/core-auth-migration.md:727-738`).
- **The apps don't pick up the invite.** On iOS and Windows, `/invite/*` links open in the browser, never in the app.
  On Android the app drops the link while signed out. The invite page and emails offer no app download. On Apple, an
  invite that was held through sign-up most likely ends on an "invite no longer valid" error, even though the person
  has already joined (details below).

**(2) Is the blocked confirmation email at a work domain fixed?** **No change records a fix, and nothing shows it was
tested.** No commit, note or doc mentions a fix. The only related change is `ecfda74b` (2026-11-16): it always shows
the *invite* link to copy. That doesn't help with the *confirmation* email, which has no copy-link fallback.

DNS is mostly in good shape: SPF passes and aligns through a custom MAIL FROM, and DMARC exists at `p=none`. DKIM
can't be confirmed from public DNS, because SES selectors are random tokens.

The likely causes of a quarantine at a work domain are still in place:

- the sending domain is about 4 weeks old (bought 2026-11-13);
- the message is a generic "Confirm your email" sent from a `no-reply@` address;
- every link points to the same young domain;
- single-use links are vulnerable to link-scanner pre-clicks.

**It is still a single point of failure for anyone invited at a work domain.** Devon's test send (below) is the only
way to know where it stands today.

---

## 1. Invite token lifecycle (server, `origin/main`)

| Step | Where | What happens |
|---|---|---|
| Create | `server/routes/workspaces.ts:156-196` | An admin invites an email address. If the address belongs to an existing **verified** account, that account is added directly and gets the "added you" email (`:171-186`). Otherwise `upsertInvite` stores a row in `workspace_invites` keyed by (workspace, email), holding the SHA-256 of a 24-byte random token, with a 14-day expiry (`server/workspaces.ts:41,60-70`). The response includes `inviteUrl` so the admin can copy it (`:194`). |
| Email | `server/workspaces.ts:88-100` → `server/mail.ts:71-93` | Subject "X invited you to W on Notivelo", with an "Accept invite" button that links to `${PUBLIC_URL}/invite/<token>`. Sent over SMTP (SES in prod) from `MAIL_FROM` (`server/mail.ts:41-43`). |
| Resend | `server/routes/workspaces.ts:199-216` | New token; the old link stops working. |
| Look up | `GET /api/invites/:token`, `server/routes/workspaces.ts:219-240` | Public. Returns the workspace, inviter, the invited email and the role. |
| Accept (signed in) | `POST /api/invites/:token/accept`, `server/routes/workspaces.ts:244-266` | The account's email must match the invited email (`:251-252`, otherwise 403). Adds the membership and grants, then deletes the invite. |
| Auto-accept | `acceptPendingInvites`, `server/verification.ts:96` | Called when the address is proven: at email confirmation (`consumeVerificationToken`, `:112-122`), at password sign-up when the account starts verified (`server/routes/auth.ts:126`), at a core sign-in with `email_verified=true` (`server/identity/users.ts:61,79`), and at password reset (`markVerifiedByReset`, `server/verification.ts:139-142`). The invite row is **deleted** as soon as it is applied. |
| Sign-up gate | `maySignUp`, `server/routes/auth.ts:73-81` | `SIGNUP_MODE=invite` (the prod default, `server/config.ts:56-59`): password sign-up is allowed only for an email with a live invite. |
| Unverified clean-up | `server/verification.ts:18-19` | Accounts still unconfirmed after 7 days are deleted. |

## 2. What the invitee sees today, per platform

### Web (desktop or phone browser, no app installed)

1. The email "Devon invited you to W on Notivelo" arrives from `Notivelo <no-reply@notiveloapp.com>`. They click
   **Accept invite**.
2. `/invite/<token>` shows "Join W. Devon invited **you@work.com** to join as a member", with the button **Sign in
   or create an account** (`src/components/sharing/InvitePage.tsx:115-145`).
3. Clicking it saves `token workspaceId` in localStorage (`noteapp.pendingInvite`) and opens `/login`
   (`InvitePage.tsx:76-79`).
4. `/login` opens in **sign-in** mode ("Welcome back"). Because an invite is pending, the "New here? Create an
   account" link is offered (`src/pages/Login.tsx:51,177-185`). With `AUTH_MODE=both` the page also shows **Sign in
   with Notivelo account** above the password form (`Login.tsx:88-99`). The email field is **not** pre-filled with
   the invited address (`Login.tsx:38` reads only `?email=`, and `InvitePage` doesn't pass it).
5. **Path A, password sign-up (the only path that works for a new person):**
   1. They click Create an account and enter name, email and password. `POST /auth/register`
      (`server/routes/auth.ts:97-133`) creates an **unverified** account and a personal "Name's Space" workspace, and
      sends "Confirm your email for Notivelo" with a 24-hour single-use link (`server/verification.ts:84-91`). The
      invite is **not** applied yet (`auth.ts:124-126`).
   2. If they type a different address than the one invited, sign-up is refused with "Sign-up is by invitation only"
      (`auth.ts:66,109`).
   3. The app shows only "Check your email" (`src/App.tsx:53-62`), with Resend and "I've confirmed".
   4. They click the link in the email. `/verify-email` confirms the address, and the server applies the invite in the
      same transaction (`server/verification.ts:112-122`).
   5. **Same browser:** VerifyEmail goes to `/` (`src/pages/VerifyEmail.tsx:17,41`). `Home` reads the pending invite
      (`src/App.tsx:159`), sees the workspace is already in the list, and opens **`/w/<workspace>`**. ✅
   6. **Different browser or device** (common: Outlook or Gmail on the phone, or a work webmail's own browser): that
      tab shows "confirmed" and sends them to `/login`. Back in the original tab, "I've confirmed" or Resend picks up
      the change (`src/store/session.ts:64-75`), and Home again opens the workspace. ✅ If they sign in fresh in the
      new browser instead, there is no pending invite there, so they land in whichever workspace Home chooses (often
      their own empty "Name's Space"), not the one they were invited to. ⚠️
6. **Path B, "Sign in with Notivelo account":** this goes to `/api/auth/oidc/login?return=/` (`Login.tsx:95-98`),
   then to id.notiveloapp.com. The pending invite survives because it is in localStorage. `return_to` is stored
   server-side with the OIDC state (`server/identity/routes.ts:55-66`); it is `/` because the button is on `/login`,
   and Home then completes the invite. **But a person with no core account can't get past the core's sign-in page.**
   core-v1 is an import of 5 accounts. The discovery document advertises no registration or `prompt=create`, and
   `/signup` and `/register` return 404. If the core did create the account, Notivelo would create the user without
   any invite gate (`server/identity/users.ts:70-90`) and would apply the invite only when the core says
   `email_verified=true` (`:79`). An unverified core account would end up on Notivelo's own "Check your email" screen.
7. **No app download prompt** anywhere in this flow: not in the invite email, the invite page, "Check your email" or
   VerifyEmail. The only promotion is Settings → Get the apps and the Windows banner, after joining.

### iPhone and iPad (Capacitor app 1.5.x in the App Store today, or 2.0 native on TestFlight)

- The AASA served on prod lists only `/w/*` and `/page/*` (`server/wellKnown.ts:81-84`, confirmed live). So an
  `/invite/...` link **always opens in Safari** (or the mail app's browser), and the web flow above applies.
  **Installed or not, the app doesn't open.**
- After joining on the web they are inside the workspace on the **web**. Nothing points them to the App Store. When
  they later install the app and sign in, the workspace is there.
- The 2.0 native app can handle invites. `onContinueUserActivity` and `onOpenURL` keep the token in
  `session.pendingInvite` (`apps/apple/Sources/Shared/NotiveloApp.swift:27-45`). Once signed in, the app shows the
  Join dialog (`Shell/ShellRouting.swift:29-34`), which looks up the invite and accepts it
  (`Shell/Members.swift:299-400`). This only starts working when `/invite/*` is added to the AASA with the 2.0
  release (`server/wellKnown.ts:77-78`). Two problems remain for a **new** person (read from the code, not run):
  - `pendingInvite` is held **in memory only** (`SessionModel.swift:85`). If the app is closed while they go to their
    mail app to confirm, the invite is forgotten (it was applied on the server anyway, so they join, but the app
    doesn't open that workspace).
  - If the app stays alive: confirming applies **and deletes** the invite. When the shell appears, the Join dialog
    looks up the token, gets 404 "This invite link is no longer valid" (`Members.swift:374-382`), and shows an error
    to someone who has in fact joined. The web avoids this by remembering the workspace id
    (`InvitePage.tsx:24-33`); the native apps store only the token.
- Sign-up in the app is password only: "Create an account" calls `Core.register`
  (`SessionModel.swift:333-365`, `Shell/SignInScreen.swift:106-123`). The app then shows the same "Check your email"
  gate (`Shell/CheckEmail.swift`).

### Mac (2.0 native)

Same as above. macOS universal links also depend on the AASA, so `/invite/*` opens the browser until 2.0. A
`notivelo://invite/<token>` link would work, but no email contains one.

### Android (2.0 native, `apps/android-native`)

- The manifest claims `https://app.notiveloapp.com/invite/` (`AndroidManifest.xml:31-44`). However,
  `/.well-known/assetlinks.json` returns **404** on prod (it needs `ANDROID_CERT_SHA256`, `server/wellKnown.ts:4`). So
  the links aren't verified app links: Android shows a chooser or opens the browser.
- If the app does get the link while **signed out**, it is **dropped**: `DeepLinkFollower.onState` clears the link
  when the phase is SignedOut (`ui/palette/DeepLink.kt:71`). After signing up they land in the app with no Join
  dialog. Signed in, it opens the Join dialog (`DeepLink.kt:99`).
- The old Capacitor app (`apps/mobile`, on main) has the same assetlinks problem.

### Windows (2.0 native)

- The app claims `app.notiveloapp.com` (`Package.appxmanifest.template:58-63`). The server's
  `windows-app-web-link` lists only `/w/*` (`server/wellKnown.ts:96-97`), and the app accepts only `/w/` paths
  (`apps/windows/Notivelo.Windows/Text/Left18LinkRules.cs:15`). So **invite links always open in the browser**, and
  the web flow above applies.
- In the app, invites can only be joined by pasting the link into the Join dialog (`Data/People.cs:45-53`,
  `CoreNotesSource.People.cs:88`), and only after signing in.

## 3. Gaps (most important first)

| # | Gap | Evidence |
|---|---|---|
| G1 | **The confirmation email is a hard gate with no fallback.** A new invitee can't get in without receiving one email at their work address. The invite link (which did reach them) doesn't count, by design. Password reset also verifies, but that is another email from the same sender. | `server/verification.ts:11-15,84-91`; `server/routes/auth.ts:122-130`; `src/App.tsx:53-62` |
| G2 | **The OIDC path is a dead end for new people**, yet it is the most prominent button on the login page in `AUTH_MODE=both`. When Devon flips to `AUTH_MODE=oidc` (runbook step 5), password sign-up is refused (403) and **invitees with no core account can't join at all**. | `Login.tsx:88-99`; `server/routes/auth.ts:87-95`; `docs/design/core-auth-migration.md:727-738,786`; the core's discovery has no registration |
| G3 | **The confirmation link is single-use and opened by a plain GET.** Work mail filters that "click" links (Defender Safe Links detonation, Mimecast, Proofpoint) can use up the token. The person's own click then shows "invalid or has expired" when they aren't signed in in that browser (the account is in fact confirmed). | `server/verification.ts:8-10,112-122`; `src/pages/VerifyEmail.tsx:20-35` |
| G4 | **The invite page doesn't carry the invited email into sign-up**: the form is empty and in sign-in mode. A typo or a different alias gets "Sign-up is by invitation only". | `InvitePage.tsx:76-79`; `Login.tsx:35-38,51`; `server/routes/auth.ts:73-81` |
| G5 | **Apps don't open invite links.** The AASA has no `/invite/*` (deferred to 2.0), the Windows web-link has `/w/*` only, and Android's assetlinks is 404. | `server/wellKnown.ts:77-97`; live AASA; `Left18LinkRules.cs:15` |
| G6 | **Native apps lose or mishandle the invite across sign-up.** Android drops the link while signed out. Apple keeps it in memory only, and after confirmation shows "no longer valid" because the invite was already applied and deleted. | `DeepLink.kt:71`; `SessionModel.swift:85`; `ShellRouting.swift:29-34`; `Members.swift:374-382`; `server/routes/workspaces.ts:260` |
| G7 | **No app download step.** The invite email, invite page and confirmation pages never mention the apps. | `server/workspaces.ts:88-100`; `InvitePage.tsx`; `CheckEmail.tsx` |
| G8 | Confirming in another browser and then signing in there lands in the personal space, not the invited workspace (no pending invite in that browser). | `src/App.tsx:155-170`; `InvitePage.tsx:24-33` |
| G9 | Every invitee also gets an empty personal "Name's Space", so they see two workspaces. | `server/routes/auth.ts:128`; `server/identity/users.ts:80` |
| G10 | `login_hint` is supported by the BFF but the web doesn't send it. If core sign-up exists later, the invited email won't be pre-filled there either. | `server/identity/routes.ts:86`; `Login.tsx:95-98` |

## 4. Email deliverability

### Who sends what

| Email | Sender | Path |
|---|---|---|
| Workspace invite, page invite, "added you" | Notivelo server, SMTP via **AWS SES**, `MAIL_FROM` = `Notivelo <no-reply@notiveloapp.com>` | `server/mail.ts`; `docs/DEPLOY_CONTRACT.md:33-36`; `deploy/.env.example:45`; set in prod at the 2026-11-14 cutover |
| Confirmation (local sign-up), password reset | Same (SES, `no-reply@notiveloapp.com`) | `server/verification.ts:84-91` |
| Anything sent by id.notiveloapp.com | Not shown in this repo. core-v1 has no sign-up, so a new invitee never receives an email from the core. | `docs/design/core-auth-migration.md:731-738` |

So for a new invitee, **both emails come from SES as `no-reply@notiveloapp.com`**.

### DNS (public, 2026-12-10)

| Record | Value | Verdict |
|---|---|---|
| `notiveloapp.com` TXT (SPF) | `v=spf1 include:_spf.mx.cloudflare.net include:amazonses.com ~all` | OK. Covers SES and Cloudflare Email Routing. |
| `bounce.notiveloapp.com` MX | `10 feedback-smtp.us-east-1.amazonses.com` | A **custom MAIL FROM** is set up in SES (us-east-1). |
| `bounce.notiveloapp.com` TXT | `v=spf1 include:amazonses.com ~all` | OK. SPF passes **and aligns** with the From domain (relaxed). |
| `_dmarc.notiveloapp.com` TXT | `v=DMARC1; p=none; rua=mailto:dmarc@notiveloapp.com` | Present, monitoring only. |
| DKIM for SES | Selectors are 3 random tokens (`<token>._domainkey` CNAME to `<token>.dkim.amazonses.com`); none are named in the repo. Common names checked (`default`, `s1`, `s2`, `selector1`, `selector2`, `k1`, `google`, `resend`, `mail`, `dkim`, `amazonses`): none exist. | **Not verifiable from public DNS.** A custom MAIL FROM needs a verified SES identity, so DKIM is probably on. Confirm it in the SES console or in a received message's headers (`dkim=pass header.d=notiveloapp.com`). |
| `cf2024-1._domainkey.notiveloapp.com` | DKIM key (Cloudflare Email Routing) | Doesn't affect SES mail. |
| `notiveloapp.com` MX | Cloudflare Email Routing (route1-3) | Inbound only, so `dmarc@` reports can arrive. |

### History

- No commit or doc mentions a blocked confirmation email or a deliverability fix. `git log --grep` for
  `deliverab|spam|dmarc|dkim|spf|quarantin|verification email|junk|blocked` finds only `ecfda74b` (2026-11-16):
  "Email can land in spam or never arrive (new sending domain, SES sandbox), so … now always offer the link". That
  covers **invites only**.
- `docs/LAUNCH_CHECKLIST.md:43,53,118` ("SES out of the sandbox", "check spam") and `docs/DOMAIN_MOVE.md:27-32`
  (DKIM, SPF, DMARC, "check it passes DKIM/SPF") are still unchecked boxes in the repo. Whether SES left the sandbox
  isn't recorded. If it is still in the sandbox, mail to any unverified address (such as a new invitee) is refused
  outright, which looks the same as "never arrived".

### Why a work domain would still quarantine it

All of the following hold today. None of them is a DNS misconfiguration:

- The domain is young (bought 2026-11-13), and corporate filters (Defender for Office 365, Mimecast, Proofpoint)
  weigh domain age and low sending volume.
- DMARC `p=none` gives no enforcement signal, and there is no BIMI.
- The From is `no-reply@`, the subject is the generic "Confirm your email for Notivelo", and the link points to the
  same young domain.
- Scanners that pre-click links can use up the single-use token (G3), so even a delivered email can fail.

**Status: not shown to be fixed.** It needs the test send below plus a look at the headers (`Authentication-Results`)
of whatever arrives.

## 5. Fallbacks that avoid the confirmation email

| Option | Exists today? |
|---|---|
| The invite token proves email ownership | **No**, by design (`server/verification.ts:14-15`). The token is also given to the inviting admin (`inviteUrl`), so it doesn't strictly prove the mailbox. But the invite **email** reached the person. A token that was never shown to the admin (or a second token only in the email) could. |
| Sign in with Google, Apple or Microsoft | **No.** Not in Notivelo, and nothing shows the core has it. The core's `verified_by` field (`server/identity/core.ts:417`) would support it later. Microsoft Entra is registered only for OneNote import (`MS_CLIENT_ID`), not for sign-in. |
| A code instead of a link | **No.** Link only. |
| Admin marks the person verified | **No** admin endpoint. |
| Password reset | Yes, verifies (`markVerifiedByReset`), but it is another email from the same sender. |

## 6. Recommended fixes, ranked

| Rank | Fix | Effort | Closes |
|---|---|---|---|
| 1 | **Run the test send** (below), then read `Authentication-Results`. Confirm in the SES console that the account is out of the sandbox and that DKIM for `notiveloapp.com` is verified. | Devon, 15 min | Answers (2) |
| 2 | **Let the invite email verify the address.** Accepting an invite from a link that was emailed counts as proof: when the account's email equals the invited email and the token came from the email, mark the account verified and join in one step. To keep the "admin also has the link" concern out, give the email link a second token never returned in `inviteUrl` (for example `/invite/<token>?e=<emailProof>`), or verify only via the emailed variant. Most work-domain invitees then never need a second email. | M (server `verification.ts` + `routes/workspaces.ts` + `routes/auth.ts` register taking an invite proof; web `InvitePage`/`Login`; tests) | G1, most of G3 |
| 3 | **A 6-digit code alongside the link** in the confirmation email, typed on "Check your email". It survives link scanners, avoids single-use link pre-clicks, and works across devices. | S-M (server + web + Apple/Android/Windows Check-email screens) | G3, G8 |
| 4 | **Invite page → sign-up with the address pre-filled**: open `/login?mode=register&email=<invited>` from `InvitePage.signInFirst`, and lock or hint the email field. Pass `login_hint` on the core button. | S (web only) | G4, G10 |
| 5 | **Sort out the OIDC button for invitees before `AUTH_MODE=oidc`.** Either keep `both` until the core supports self sign-up (ask Church Platform for core sign-up with `prompt=create` and an email-verified flow), or hide the core button while an invite is pending. Don't flip to `oidc` while invite-based onboarding depends on local sign-up. | S on our side, plus a core ask | G2 |
| 6 | **Deliverability hygiene:** move DMARC to `p=quarantine` once `rua` reports show SES passing; use a clear From (`Notivelo <hello@notiveloapp.com>` or the inviter's name as display name with Reply-To set to the inviter); make the confirmation email name the workspace ("Confirm your email to join W"); make the confirmation page require a click (a POST button) instead of acting on page load, so scanners can't use the token. | S | G3, part of G1 |
| 7 | **Native invite handling:** persist the pending invite token **and workspace id** (Apple: UserDefaults; Android: don't drop on SignedOut, keep it like Apple). After sign-in, if the workspace is already joined, open it instead of the Join dialog (match the web's `takePendingInvite`). Treat 404 after a fresh confirmation as "already joined". | M (Apple + Android + Windows) | G6 |
| 8 | **Open invites in the apps with 2.0:** add `/invite/*` (and `/shared/*`) to `AASA_PATHS` and the Windows web-link paths, accept `/invite/` in `Left18LinkRules.IsOurs`, and publish `assetlinks.json` (set `ANDROID_CERT_SHA256`). | S (already planned for 2.0, `server/wellKnown.ts:77-78`) | G5 |
| 9 | **Download prompt:** after joining on the web on a phone, show a one-time "Get the app" card (App Store / Play link). Add "Get the app" links to the invite email footer. | S | G7 |
| 10 | Skip creating the personal space for someone who joins through an invite (create it on first use). | S | G9 |

## 7. Test send: steps for Devon

No account, API token or test-send endpoint was available to this audit without using secrets, so nothing was sent.
The Notivelo connector has no invite tool. Two emails, both through the normal product:

1. **Invite email (a):** in the web app (app.notiveloapp.com), open Settings → Members for a workspace you're happy
   to add a test member to, and invite `devon@petersenproducts.com` as **Viewer**. Note the time (UTC).
2. **Confirmation email (b):** open the invite link in a **private window** (or copy it from the Members panel),
   click **Sign in or create an account**, then **Create an account**, and sign up with
   `devon@petersenproducts.com` and any password. That sends "Confirm your email for Notivelo". Note the time. The
   core sign-in button is not the path a new invitee can use, so it isn't tested.

Both emails come from **`Notivelo <no-reply@notiveloapp.com>`** via AWS SES us-east-1 (envelope/MAIL FROM
`bounce.notiveloapp.com`). Check the inbox, junk and the quarantine (Defender: security.microsoft.com → Quarantine,
or the Mimecast/Proofpoint digest). If either arrives, open the message source and look for `spf=pass`,
`dkim=pass header.d=notiveloapp.com` and `dmarc=pass`.

Afterwards, remove the test member (or delete the test account in Settings → Account), or let the unconfirmed account
expire after 7 days. Revoke the pending invite if it wasn't used.
