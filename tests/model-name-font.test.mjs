import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright';

test('model names use native body fonts and retain their exact text in both contexts',{timeout:30000},async()=>{
  const browser=await chromium.launch({headless:true,executablePath:[chromium.executablePath(),'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(file=>fs.existsSync(file))});
  try{
    const page=await browser.newPage();
    const name='claude-opus-5-5 · 中文供应商 · Codex';
    await page.setContent(`<style>:root{--font-sans:system-ui}body{font-family:system-ui;font-size:13px}.brand{font-family:monospace;font-variant:small-caps;letter-spacing:4px}</style><button><span class="axhub-model-name"><span class="brand">${name}</span></span></button><div role="dialog"><span class="axhub-model-name brand">${name}</span></div><p class="brand">Unrelated text</p>`);
    await page.addStyleTag({content:fs.readFileSync(new URL('../desktop/renderer/axhub.css',import.meta.url),'utf8')});
    const result=await page.evaluate(()=>({body:getComputedStyle(document.body).fontFamily,labels:[...document.querySelectorAll('.axhub-model-name')].map(node=>{const text=node.querySelector('span')??node;const style=getComputedStyle(text);return {text:text.textContent,font:style.fontFamily,variant:style.fontVariant,spacing:style.letterSpacing}}),unrelated:getComputedStyle(document.querySelector('p')).fontFamily}));
    for(const label of result.labels){assert.equal(label.text,name);assert.equal(label.font,result.body);assert.equal(label.variant,'normal');assert.equal(label.spacing,'normal');}
    assert.equal(result.unrelated,'monospace');
  }finally{await browser.close();}
});
