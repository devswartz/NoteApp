// The old Tauri app's "install the new Windows app" banner (src/components/NewWindowsAppBanner.tsx): Install downloads the
// native installer for this PC's architecture from the website, never the Microsoft Store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bannerDue, installerUrl, isTauriWindows, windowsArch } from '../src/components/NewWindowsAppBanner.tsx';

const WIN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';

test('installer: the website download of the newest native installer, per architecture', () => {
  assert.equal(installerUrl('x64'), 'https://downloads.notiveloapp.com/latest/Notivelo-Setup-x64.exe');
  assert.equal(installerUrl('arm64'), 'https://downloads.notiveloapp.com/latest/Notivelo-Setup-arm64.exe');
});

test('architecture: arm from the client hint, x64 otherwise', async () => {
  const hints = (architecture?: string) => ({ getHighEntropyValues: async () => ({ architecture, bitness: '64' }) });
  assert.equal(await windowsArch(hints('arm')), 'arm64');
  assert.equal(await windowsArch(hints('x86')), 'x64');
  assert.equal(await windowsArch(hints(undefined)), 'x64');
  assert.equal(await windowsArch(undefined), 'x64');
  assert.equal(await windowsArch({}), 'x64');
  assert.equal(await windowsArch({ getHighEntropyValues: async () => { throw new Error('denied'); } }), 'x64');
});

test('no Microsoft Store link left in the banner', () => {
  const src = readFileSync(new URL('../src/components/NewWindowsAppBanner.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /apps\.microsoft\.com|ms-windows-store:/);
});

test('shown only in the Tauri app on Windows, and not within a day of closing it', () => {
  assert.equal(isTauriWindows('tauri', WIN_UA), true);
  assert.equal(isTauriWindows('tauri', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), false);
  assert.equal(isTauriWindows('web', WIN_UA), false);
  assert.equal(isTauriWindows('capacitor', WIN_UA), false);
  const now = 10 * 864e5;
  assert.equal(bannerDue(null, now), true);
  assert.equal(bannerDue(String(now - 1000), now), false);
  assert.equal(bannerDue(String(now - 864e5), now), true);
});
