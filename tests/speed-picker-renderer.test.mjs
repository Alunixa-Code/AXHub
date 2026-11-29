import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import * as asar from '@electron/asar';
import { patchEffortPicker } from '../scripts/lib/desktop-integration-patches.mjs';

const root = path.resolve(import.meta.dirname, '..');
const archive = process.env.AXHUB_TEST_ASAR || path.join(root, '.build/upstream/runtime/resources/app.asar');
const require = createRequire(import.meta.url);

test('original native speed control stays clickable at Ultra for every model and uses three distinct theme colors', {
  skip: !fs.existsSync(archive), timeout: 60000,
}, async t => {
  let browser, server;
  t.after(async () => {
    if (browser) await browser.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  });
  const names = asar.listPackage(archive).map(name => name.replaceAll('\\', '/').replace(/^\//, ''));
  const read = name => asar.extractFile(archive, name.split('/').join(path.sep)).toString();
  const primary = names.find(name => /^webview\/assets\/app-primary-.*\.js$/.test(name));
  const shared = names.find(name => /^webview\/assets\/app-shared-.*\.js$/.test(name));
  // Export the pinned native header and menu root for this fixture only.
  const header = `${patchEffortPicker(read(primary))}
export function axhubInitSpeedTest(){y3e();return {Menu:Ud,Context:window.__REACT_INTL_CONTEXT__}}
export {p3e as AxhubSpeedTest};`;
  const sharedSource = `${read(shared)}\nexport {qy as AxhubMenuRoot};`;
  const localeName = names.find(name => /^webview\/assets\/zh-CN-.*\.js$/.test(name));
  const localeSource = read(localeName), chinese = {};
  for (const name of ['standard', 'fast', 'ultrafast']) {
    const key = `serviceTier.${name}.label`;
    const match = localeSource.match(new RegExp(`"${key.replaceAll('.', '\\.')}":\`([^\`]*)\``));
    assert(match, `Missing native translation ${key}`);
    chinese[key] = match[1];
  }
  const styles = names.filter(name => /^webview\/assets\/(?:app-primary-|app-initial-|app-shared-).*\.css$/.test(name));
  const html = `<!doctype html><html data-theme="dark"><head><meta charset="utf-8">
${styles.map(name => `<link rel="stylesheet" href="/${name}">`).join('')}</head>
<body><div id="root"></div><script type="module">
import {axhubInitSpeedTest,AxhubSpeedTest} from ${JSON.stringify(`/${primary}`)};
import {ggn as react,pnn as initReact,$fn as client,AxhubMenuRoot} from ${JSON.stringify(`/${shared}`)};
window.axhubBridge={};initReact();const React=react(),h=React.createElement;
const {Context,Menu}=axhubInitSpeedTest(),chinese=${JSON.stringify(chinese)};
function Fixture(){
 const [tier,setTier]=React.useState(null),[model,setModel]=React.useState('custom/model'),[locale,setLocale]=React.useState('en');
 window.setFixtureModel=setModel;window.setFixtureLocale=setLocale;window.fixtureTier=tier;
 return h(Context.Provider,{value:{locale,formatMessage:d=>locale==='zh-CN'?(chinese[d.id]??d.defaultMessage):d.defaultMessage}},
  h(AxhubMenuRoot,{open:true,modal:false,onOpenChange(){},children:[
   h(Menu.Trigger,{key:'trigger',children:h('button',null,'Models')}),
   h(Menu.Content,{key:'content',style:{width:520},children:h(AxhubSpeedTest,{
    isExplicitModelSelection:true,selectedPowerSelection:{model,modelLabel:model,reasoningEffort:'ultra',labels:{model,effort:'Ultra'}},
    selectedServiceTier:tier,serviceTierOptions:[],serviceTierOptionsLoading:true,showUltraUsageWarning:true,
    onSelectServiceTier:setTier,onToggle(){},onResetToDefault(){}
   })})
  ]}));
}
client().createRoot(document.getElementById('root')).render(h(Fixture));
</script></body></html>`;
  server = http.createServer((request, response) => {
    const name = decodeURIComponent(request.url.split('?')[0]).replace(/^\//, '');
    response.setHeader('cache-control', 'no-store');
    if (!name) { response.setHeader('content-type', 'text/html'); response.end(html); return; }
    if (!names.includes(name)) { response.writeHead(404).end(); return; }
    response.setHeader('content-type', name.endsWith('.css') ? 'text/css' : 'application/javascript');
    response.end(name === primary ? header : name === shared ? sharedSource : read(name));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const { chromium } = require('playwright');
  const executablePath = [chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(file => fs.existsSync(file));
  assert(executablePath, 'A local Chromium browser is required');
  browser = await chromium.launch({ headless: true, executablePath });
  const page = await browser.newPage({ viewport: { width: 640, height: 240 }, reducedMotion: 'reduce' });
  const errors = [], results = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'networkidle' });
  const button = page.locator('[data-axhub-speed]');
  await button.waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await button.count(), 1, 'The restored button must not duplicate the native toggle');
  for (const [theme, locale] of [['dark', 'en'], ['light', 'zh-CN']]) {
    await page.evaluate(({ theme, locale }) => {
      document.documentElement.dataset.theme = theme; window.setFixtureLocale(locale);
    }, { theme, locale });
    for (const model of ['gpt-5.4', 'claude-sonnet-5-5', 'deepseek-v4.1-flash', 'gemini-4-hydrogen', 'custom/model']) {
      await page.evaluate(model => window.setFixtureModel(model), model);
      const colors = [];
      for (const [tier, label] of [['off', 'standard'], ['priority', 'fast'], ['ultrafast', 'ultrafast']]) {
        const expectedLabel=locale === 'zh-CN' ? chinese[`serviceTier.${label}.label`] : { standard: 'Standard', fast: 'Fast', ultrafast: 'UltraFast' }[label];
        await page.waitForFunction(tier => document.querySelector('[data-axhub-speed]')?.dataset.axhubSpeed === tier, tier);
        await page.waitForFunction(label=>document.querySelector('[data-axhub-speed]')?.getAttribute('aria-label')===label,expectedLabel);
        const state = await button.evaluate(element => {
          const style = getComputedStyle(element), box = element.getBoundingClientRect();
          return { label: element.getAttribute('aria-label'), color: style.color, visibility: style.visibility,
            pointerEvents: style.pointerEvents, x: box.x, y: box.y, width: box.width, height: box.height };
        });
        assert.equal(state.label, locale === 'zh-CN' ? chinese[`serviceTier.${label}.label`] :
          { standard: 'Standard', fast: 'Fast', ultrafast: 'UltraFast' }[label]);
        assert.equal(state.visibility, 'visible'); assert.equal(state.pointerEvents, 'auto');
        const reset = await page.getByRole('menuitem', { name: 'Reset to default', exact: true }).boundingBox();
        assert.equal(state.y, reset.y); assert.equal(state.width, reset.width); assert.equal(state.height, reset.height);
        assert(state.x < reset.x, 'Speed must appear at the left opposite the reset button');
        colors.push(state.color); results.push({ theme, locale, model, tier, ...state });
        await button.click();
      }
      await page.waitForFunction(() => window.fixtureTier === null);
      assert.equal(new Set(colors).size, 3, 'Off, Fast and UltraFast must have distinct native colors');
    }
  }
  assert.deepEqual(errors, []);
  const evidence = path.join(root, '.artifacts/protocol-speed');
  fs.mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: path.join(evidence, 'native-speed.png') });
  fs.writeFileSync(path.join(evidence, 'renderer.json'), JSON.stringify({ archive, results, errors,
    boundary: 'Original native React header, Menu primitives, icons and CSS; fixture exports and Intl provider only, no Electron window.' }, null, 2) + '\n');
});
