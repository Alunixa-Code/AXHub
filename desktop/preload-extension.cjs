'use strict';
{
  const { contextBridge, ipcRenderer } = require('electron');
  contextBridge.exposeInMainWorld('axhubBridge', Object.freeze({
    invoke: async (action, data = {}) => {
      const result = await ipcRenderer.invoke('axhub:invoke', { action, data });
      if (!result?.ok) throw new Error(result?.error || 'AXHub request failed');
      return result.value;
    },
    subscribe: callback => {
      const listener = () => callback();
      ipcRenderer.on('axhub:changed', listener);
      return () => ipcRenderer.removeListener('axhub:changed', listener);
    },
    onActivity: callback => {
      const listener = (_event, value) => callback(value);
      ipcRenderer.on('axhub:activity', listener);
      return () => ipcRenderer.removeListener('axhub:activity', listener);
    },
    onOpenSettings: callback => {
      const listener = () => callback();
      ipcRenderer.on('axhub:open-settings', listener);
      return () => ipcRenderer.removeListener('axhub:open-settings', listener);
    },
  }));
}
