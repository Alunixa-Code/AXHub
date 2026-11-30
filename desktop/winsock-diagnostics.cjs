'use strict';
const path = require('node:path');
const { execFile } = require('node:child_process');

const hints = {
  en: 'Astrill’s ASProxy64.dll is registered in Winsock and may be causing this crash. Remove the Astrill LSP using Astrill’s uninstall tools, run {reset} in an administrator terminal, then restart Windows.',
  'zh-CN': '检测到 Astrill 的 ASProxy64.dll 已注册到 Winsock，可能导致此次崩溃。请通过 Astrill 的卸载工具卸载其 LSP，然后在管理员终端执行 {reset}，再重启 Windows。',
  'zh-TW': '偵測到 Astrill 的 ASProxy64.dll 已註冊至 Winsock，可能造成此當機。請使用 Astrill 的移除工具移除其 LSP，然後在系統管理員終端機執行 {reset}，再重新啟動 Windows。',
  ja: 'Winsock に登録された Astrill の ASProxy64.dll がクラッシュの原因である可能性があります。Astrill のアンインストールツールで LSP を削除し、管理者のターミナルで {reset} を実行して Windows を再起動してください。',
  ko: 'Winsock에 등록된 Astrill의 ASProxy64.dll이 충돌을 일으킬 수 있습니다. Astrill 제거 도구로 LSP를 제거하고 관리자 터미널에서 {reset}을 실행한 후 Windows를 다시 시작하세요.',
  es: 'ASProxy64.dll de Astrill está registrado en Winsock y podría causar este fallo. Desinstala su LSP con las herramientas de Astrill, ejecuta {reset} en un terminal de administrador y reinicia Windows.',
  fr: 'ASProxy64.dll d’Astrill est enregistré dans Winsock et peut causer ce plantage. Désinstallez le LSP via les outils d’Astrill, exécutez {reset} dans un terminal administrateur, puis redémarrez Windows.',
  de: 'Astrills ASProxy64.dll ist in Winsock registriert und kann diesen Absturz verursachen. Entfernen Sie das LSP mit dem Astrill-Deinstallationsprogramm, führen Sie {reset} im Administrator-Terminal aus und starten Sie Windows neu.',
};
const accessViolation = code => Number.isInteger(code) && (code >>> 0) === 0xc0000005;
const astrillCatalogEntry = text => /(?:^|[\\/"'\s])ASProxy64\.dll(?=$|["'\s])/im.test(text);

function detectAstrill({ windows = process.platform === 'win32', systemRoot = process.env.SystemRoot, run = execFile } = {}) {
  if (!windows || !systemRoot || !path.win32.isAbsolute(systemRoot)) return Promise.resolve(false);
  return new Promise(resolve => {
    run(path.win32.join(systemRoot, 'System32', 'netsh.exe'), ['winsock', 'show', 'catalog'],
      { windowsHide: true, timeout: 1800, maxBuffer: 512 * 1024 },
      (error, output) => resolve(!error && astrillCatalogEntry(output)));
  }).catch(() => false);
}

function astrillHint(locale) {
  const tag = String(locale).toLowerCase().replaceAll('_', '-');
  const key = /^zh(?:-|$)/.test(tag) ? (/(?:hant|tw|hk|mo)/.test(tag) ? 'zh-TW' : 'zh-CN') : tag.split('-')[0];
  return (hints[key] ?? hints.en).replace('{reset}', 'netsh winsock reset');
}
module.exports = { accessViolation, astrillCatalogEntry, detectAstrill, astrillHint };
