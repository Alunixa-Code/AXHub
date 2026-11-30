import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

test('native conversation image previews survive streamed text updates and leave message nodes owned by React', async t => {
  const server = http.createServer((request, response) => {
    const name = new URL(request.url, 'http://127.0.0.1').pathname;
    response.setHeader('content-type', name.endsWith('.js') ? 'application/javascript' : 'text/html');
    if (['/axhub-media.js', '/i18n.js'].includes(name)) {
      response.end(fs.readFileSync(new URL(`../desktop/renderer${name}`, import.meta.url)));
    } else {
      response.end('<!doctype html><html lang="zh-CN"><body><div id="root"><p id="message">Pending</p></div><script type="module">import{mountImagegenResults}from"/axhub-media.js";window.disposeMedia=mountImagegenResults();</script></body></html>');
    }
  });
  let browser;
  t.after(async () => {
    await browser?.close(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const { chromium } = require('playwright');
  const executablePath = [chromium.executablePath(),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(file => fs.existsSync(file));
  browser = await chromium.launch({ headless: true, executablePath });
  const page = await browser.newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => typeof window.disposeMedia === 'function');
  const dataUrl = `data:image/png;base64,${JSON.parse(fs.readFileSync(new URL('./fixtures/background-media.json', import.meta.url), 'utf8')).image}`;
  await page.evaluate(dataUrl => {
    window.originalMessage = document.querySelector('#message');
    window.result = { axhub_imagegen: true, prompt: 'Lake', images: [{
      path: '/fixture.png', data_url: dataUrl,
    }] };
    document.querySelector('#message').firstChild.data = JSON.stringify(window.result);
  }, dataUrl);
  await page.locator('.axhub-imagegen-preview').waitFor();
  assert.equal(await page.evaluate(() => document.querySelector('#message') === window.originalMessage), true);
  assert.equal(await page.locator('#message').isHidden(), true);
  await page.locator('.axhub-imagegen-preview').click();
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.evaluate(() => {
    window.result.prompt = 'Updated';
    document.querySelector('#message').textContent = JSON.stringify(window.result);
  });
  await page.waitForFunction(() => document.querySelector('.axhub-imagegen-preview')?.alt === 'Updated');
  assert.equal(await page.locator('.axhub-imagegen-card').count(), 1);
  await page.evaluate(() => document.querySelector('#message').remove());
  await page.locator('.axhub-imagegen-card').waitFor({ state: 'detached' });
  await page.evaluate(() => window.disposeMedia());
  assert.deepEqual(errors, []);
});
