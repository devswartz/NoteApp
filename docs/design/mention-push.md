# Push for @mentions, and catch-up for missed pushes

Status: server and web shipped on `main`. Native apps are on `rewrite/mention-push`, cut from `rewrite/native`.

## What happens
- **Push.** When `notify()` (server/notifications.ts) stores a `mention` notification, `server/mentionPush.ts` sends it as a push through the reminder channels: Web Push, APNs, FCM and WNS. Email is never used. Mentions in pages and in comments both count.
  - Title: the notification title, e.g. `Ann mentioned you in “Roadmap”`.
  - Body: a preview of at most 140 characters. For a comment it is the comment text. For a page it is the line that mentions the person.
  - Path: the page link. For a comment it adds `?thread=<id>`, which the web page view opens in Comments.
  - Delivery key: `mention:<notification id>`, so each push is sent once per target.
- **Same rules as the bell.** Only people who can see the page are notified. You are never notified of your own action. A re-added mention is deduped for 10 minutes, and each person gets at most 20 notifications a minute. A push only follows a stored notification. A locked page is pushed only to its owner, with no body.
- **Replies and thread participants** (`comment` kind) stay in-app only.
- **Catch-up.** On app open and on foreground, the app reloads `GET /notifications`. If there are unread mentions newer than the last time this device showed them, it shows a small toast: `You were mentioned in “X”`, or `N new mentions · newest in “X”`. The toast opens the newest mention. The "last shown" marker is kept per device: on the web it is `noteapp.mentionsSeen.<userId>`, and opening the bell also sets it. Read state (`read_at`) is on the server, so the bell badge clears on every device once the mention is read.

## Follow-up: "Push for mentions" setting (not on main)
For now, mention push is always on, and people can turn notifications off per device in the OS. A per-user switch needs a column, so it waits for a migration slot. **Migration numbers 035 and up clash with the parked `feat/core-auth`, which has its own 035.** Bundle this with that branch and renumber when it ships.

Migration (`server/migrations/0NN-push-mentions.sql`):

```sql
-- Push for @mentions (server/mentionPush.ts), on by default. A missing notification_settings row = defaults.
ALTER TABLE notification_settings ADD COLUMN push_mentions INTEGER NOT NULL DEFAULT 1;
```

Server changes:
- `shared/types.ts`: add `pushMentions: boolean` to `NotificationSettings`.
- `server/reminders/settings.ts`:
  - set `pushMentions: true` in `DEFAULT_SETTINGS`;
  - add `push_mentions: number` to `Row` and `pushMentions: !!r.push_mentions` in `getSettings`;
  - add `'pushMentions'` to the boolean keys in `updateSettings`;
  - write `push_mentions = @pushMentions` in the upsert (both the column list and the `DO UPDATE`).
- `server/mentionPush.ts`: in `pushMention`, return `null` when `!getSettings(userId).pushMentions`.

Web: a row in `NotificationSettingsPanel.tsx` under "Push notifications": `<AtSign/> Push for mentions`, with the hint "When someone @mentions you", and `<Toggle checked={s.pushMentions} onChange={(v) => save({ pushMentions: v })} />`. Native settings screens get the same toggle through `PATCH /notifications/settings`.

Tests: in `tests/mention-push.test.ts`, check that `PATCH /notifications/settings { pushMentions: false }` stops the push while the bell notification is still stored, and that a user with no settings row gets the push (default on).
