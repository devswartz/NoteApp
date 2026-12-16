import { chromium } from 'playwright';
const b = await chromium.launch(); const p = await b.newPage();
await p.goto('https://staging.notiveloapp.com/login', { waitUntil: 'networkidle' });
await p.getByText('Sign in with Notivelo account').click(); await p.waitForLoadState('networkidle');
await p.getByText('Create an account').click(); await p.waitForTimeout(4000);
console.log(p.url().split('?')[0], (await p.locator('body').innerText()).replace(/\s+/g,' '));
console.log(await p.locator('input,select').evaluateAll(es => es.map(e => [e.name, e.type, e.required])));
await p.screenshot({ path: 'gateway-e2e/20-signup-form.png', fullPage: true });
await b.close();
