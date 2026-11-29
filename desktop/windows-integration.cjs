'use strict';
const path = require('node:path');
const { createHash } = require('node:crypto');
const APP_ID = 'org.axhub.desktop';
const TRAY_GUID = '6c8c8aaf-3c62-4adb-9d7e-48a44cfa3181';

function instanceNamespace(userData) {
  return `axhub-desktop-${createHash('sha256').update(path.resolve(userData).toLowerCase()).digest('hex').slice(0, 20)}`;
}

function installWindowsTray(electron, iconFile, isQuitting) {
  const { app, Tray, Menu, nativeImage, BrowserWindow } = electron;
  const source = nativeImage.createFromPath(iconFile);
  if (source.isEmpty()) throw new Error('AXHub application icon is missing');
  const size=process.platform==='darwin'?22:24;
  const icon=process.platform==='win32'?source:source.resize({width:size,height:size});
  if(process.platform==='darwin')icon.setTemplateImage(true);
  const tray = process.platform==='win32' ? new Tray(icon, TRAY_GUID) : new Tray(icon);
  tray.setToolTip('AXHub');
  let mainWindow;
  const disposers = [];
  function current() {
    if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
    return BrowserWindow.getAllWindows().find(window => !window.isDestroyed() && window.webContents.getURL().startsWith('app://'));
  }
  function show(settings = false) {
    const window = current();
    if (!window) { app.emit('activate'); return; }
    if (window.isMinimized()) window.restore();
    window.show(); window.focus();
    if (settings) window.webContents.send('axhub:open-settings');
  }
  function menu() {
    const window = current();
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: window?.isVisible() ? '隐藏 AXHub' : '显示 AXHub', click: () => {
        const target = current();
        if (target?.isVisible()) target.hide(); else show();
      } },
      { label: '打开设置', click: () => show(true) },
      { type: 'separator' },
      { label: '退出 AXHub', click: () => app.quit() },
    ]));
  }
  const onWindow = (_event, window) => {
    if(process.platform!=='darwin')window.setIcon(icon);
    const loaded = () => {
      if (!mainWindow && window.webContents.getURL().startsWith('app://')) mainWindow = window;
      menu();
    };
    const closing = event => {
      if (window === mainWindow && !isQuitting()) { event.preventDefault(); window.hide(); }
    };
    window.webContents.once('did-finish-load', loaded);
    window.on('show', menu);
    window.on('hide', menu);
    window.on('close', closing);
    disposers.push(() => {
      window.webContents.removeListener('did-finish-load', loaded);
      window.removeListener('show', menu); window.removeListener('hide', menu); window.removeListener('close', closing);
    });
  };
  app.on('browser-window-created', onWindow);
  for (const window of BrowserWindow.getAllWindows()) onWindow(null, window);
  tray.on('click', () => show());
  tray.on('double-click', () => show());
  tray.on('right-click', menu);
  const secondInstance = () => show();
  app.on('second-instance', secondInstance);
  menu();
  return { tray, dispose() {
    app.removeListener('browser-window-created', onWindow); app.removeListener('second-instance', secondInstance);
    for (const dispose of disposers) dispose();
    tray.removeAllListeners(); tray.destroy();
  } };
}

module.exports = { APP_ID, TRAY_GUID, instanceNamespace, installWindowsTray };
