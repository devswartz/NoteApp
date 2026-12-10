// @mentions also go out as a push (server/mentionPush.ts): fan-out to Web Push, APNs, FCM and WNS,
// never email; same rules as the in-app notification (access, dedupe, rate limit, no self-push).
import { before, after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import WS from 'ws';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import type { DeliveryChannel, Notice } from '../server/reminders/channels.ts';

let app: TestApp;
let mp: typeof import('../server/mentionPush.ts');
const cleanup: (() => void)[] = [];
const sent: { channel: string; target: string; notice: Notice }[] = [];

function fake(name: string): DeliveryChannel {
  return {
    name,
    available: () => true,
    targets: (userId) => [`${name}:${userId}`],
    async send(target, notice) {
      sent.push({ channel: name, target, notice });
    },
  };
}

before(async () => {
  app = await startTestApp();
  mp = await import('../server/mentionPush.ts');
  mp.setMentionPushChannels(['push', 'email', 'apns', 'fcm', 'wns'].map(fake));
});
after(async () => {
  for (const c of cleanup) c();
  mp.setMentionPushChannels(null);
  await app.close();
});
beforeEach(() => {
  sent.length = 0;
});

async function team() {
  const [ann, bob, cat] = await Promise.all(['Ann', 'Bob', 'Cat'].map((n) => app.signUp(n)));
  for (const u of [bob, cat])
    await app.call('POST', `/workspaces/${ann.wsId}/members`, ann.token, {
      email: u.user.email,
      role: 'member',
    });
  const nb = (
    await app.call('POST', `/workspaces/${ann.wsId}/notebooks`, ann.token, {
      name: 'N',
    })
  ).data.id as string;
  const sec = (
    await app.call('POST', `/notebooks/${nb}/sections`, ann.token, {
      name: 'S',
    })
  ).data.id;
  const pageId = (
    await app.call('POST', `/sections/${sec}/pages`, ann.token, {
      title: 'Roadmap',
    })
  ).data.id as string;
  return { ann, bob, cat, pageId, notebookId: nb };
}
const mention = (u: TestUser) => `@[${u.user.name}](${u.user.id})`;
const pushesTo = (u: TestUser) => sent.filter((s) => s.notice.userId === u.user.id);

async function collab(u: TestUser, pageId: string) {
  class AuthedWS extends WS {
    constructor(url: string | URL) {
      super(url, ['noteapp.v1', `bearer.${u.token}`]);
    }
  }
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(`${app.wsOrigin}/collab`, pageId, doc, {
    WebSocketPolyfill: AuthedWS as unknown as typeof WebSocket,
    disableBc: true,
  });
  cleanup.push(() => {
    provider.destroy();
    doc.destroy();
  });
  const end = Date.now() + 3000;
  while (!provider.synced && Date.now() < end) await new Promise((r) => setTimeout(r, 15));
  return doc;
}
const mentionNode = (u: TestUser) => {
  const m = new Y.XmlElement('mention');
  m.setAttribute('id', u.user.id);
  m.setAttribute('label', u.user.name);
  return m;
};

test('a comment @mention is pushed on every push channel (not email), with a preview and a link to the thread', async () => {
  const { ann, bob, cat, pageId } = await team();
  const threadId = crypto.randomUUID();
  await app.call('POST', `/pages/${pageId}/comments`, ann.token, {
    threadId,
    quote: 'q',
    body: `Can you check this ${mention(bob)}?`,
  });
  await mp.flushMentionPushes();
  const b = pushesTo(bob);
  assert.deepEqual(b.map((s) => s.channel).sort(), ['apns', 'fcm', 'push', 'wns']);
  const n = b[0].notice;
  assert.equal(n.title, 'Ann mentioned you in a comment on “Roadmap”');
  assert.equal(n.body, 'Can you check this @Bob?');
  assert.equal(n.path, `/w/${ann.wsId}/p/${pageId}?thread=${threadId}`);
  assert.equal(n.key.startsWith('mention:'), true);
  assert.equal(pushesTo(ann).length + pushesTo(cat).length, 0, 'no push to the author or bystanders');

  // A reply notifies the thread's participants in-app only.
  sent.length = 0;
  await app.call('POST', `/comment-threads/${threadId}/replies`, cat.token, {
    body: 'Looks fine',
  });
  await mp.flushMentionPushes();
  assert.equal(sent.length, 0, 'replies are not pushed');
  assert.equal((await app.call('GET', '/notifications', ann.token)).data.items[0].kind, 'comment');
});

test('no push for people who cannot see the page, or for mentioning yourself', async () => {
  const { ann, bob, pageId, notebookId } = await team();
  await app.call('POST', `/pages/${pageId}/comments`, ann.token, {
    threadId: crypto.randomUUID(),
    body: `me ${mention(ann)}`,
  });
  await app.call('PATCH', `/notebooks/${notebookId}`, ann.token, {
    visibility: 'private',
  });
  await app.call('POST', `/pages/${pageId}/comments`, ann.token, {
    threadId: crypto.randomUUID(),
    body: `hey ${mention(bob)}`,
  });
  await mp.flushMentionPushes();
  assert.equal(sent.length, 0);
});

test('a page @mention is pushed once with the mentioning line as preview; re-adding it does not push again', async () => {
  const { ann, bob, pageId } = await team();
  const doc = await collab(ann, pageId);
  const frag = doc.getXmlFragment('default');
  for (let i = 0; i < 2; i++) {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText('Owner: '), mentionNode(bob), new Y.XmlText(' ships the beta')]);
    frag.push([p]);
    await new Promise((r) => setTimeout(r, 1300)); // saved with the mention
    frag.delete(0, frag.length);
    await new Promise((r) => setTimeout(r, 1300)); // saved without it
  }
  await mp.flushMentionPushes();
  const b = pushesTo(bob);
  assert.equal(b.length, 4, 'one push per channel, once');
  assert.equal(b[0].notice.title, 'Ann mentioned you in “Roadmap”');
  assert.equal(b[0].notice.body, 'Owner: @Bob ships the beta');
  assert.equal(b[0].notice.path, `/w/${ann.wsId}/p/${pageId}`);
  const inbox = (await app.call('GET', '/notifications', bob.token)).data;
  assert.equal(inbox.items[0].body, 'Owner: @Bob ships the beta', 'the bell shows the same preview');
});

test('over the per-minute cap, neither a notification nor a push', async () => {
  const { notify, MAX_PER_MINUTE } = await import('../server/notifications.ts');
  const { ann, bob, pageId } = await team();
  for (let i = 0; i < MAX_PER_MINUTE + 5; i++)
    notify(bob.user.id, {
      kind: 'mention',
      workspaceId: ann.wsId,
      actorId: ann.user.id,
      title: `m${i}`,
      link: `/w/${ann.wsId}/p/${pageId}?n=${i}`,
      data: { pageId },
    });
  await mp.flushMentionPushes();
  assert.equal(pushesTo(bob).length, MAX_PER_MINUTE * 4);
});

test('mentionNotice: other kinds are not pushed; a locked page is pushed without its content, only to its owner', async () => {
  const { db } = await import('../server/db.ts');
  const { ann, bob, pageId } = await team();
  const base = {
    id: crypto.randomUUID(),
    workspaceId: ann.wsId,
    actorId: ann.user.id,
    title: 't',
    body: 'secret text',
    link: `/w/${ann.wsId}/p/${pageId}`,
    data: { pageId },
    createdAt: new Date().toISOString(),
    readAt: null,
  };
  assert.equal(await mp.mentionNotice(bob.user.id, { ...base, kind: 'comment' }), null);
  assert.equal((await mp.mentionNotice(bob.user.id, { ...base, kind: 'mention' }))?.body, 'secret text');
  db.prepare('UPDATE pages SET locked_by = ? WHERE id = ?').run(ann.user.id, pageId);
  try {
    assert.equal(await mp.mentionNotice(bob.user.id, { ...base, kind: 'mention' }), null);
    assert.equal((await mp.mentionNotice(ann.user.id, { ...base, kind: 'mention' }))?.body, '');
  } finally {
    db.prepare('UPDATE pages SET locked_by = NULL WHERE id = ?').run(pageId);
  }
  assert.equal(mp.clipPreview('x'.repeat(300)).length, mp.MENTION_PREVIEW_MAX);
});

test('"Notify me about @mentions" off (push_mentions, migration 036): no push, the notification still arrives', async () => {
  const { ann, bob, pageId } = await team();
  const base = { id: crypto.randomUUID(), kind: 'mention' as const, workspaceId: ann.wsId, actorId: ann.user.id, title: 't', body: 'b', link: null, data: { pageId }, createdAt: new Date().toISOString(), readAt: null };
  assert.ok(await mp.mentionNotice(bob.user.id, base));
  assert.equal((await app.call('PATCH', '/notifications/settings', bob.token, { pushMentions: false })).data.pushMentions, false);
  assert.equal(await mp.mentionNotice(bob.user.id, base), null);
});
