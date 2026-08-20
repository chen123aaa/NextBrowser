const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nextbrowser', {
  list: () => ipcRenderer.invoke('nextbrowser:list'),
  create: (data) => ipcRenderer.invoke('nextbrowser:create', data),
  update: (data) => ipcRenderer.invoke('nextbrowser:update', data),
  remove: (id) => ipcRenderer.invoke('nextbrowser:delete', id),
  duplicate: (id) => ipcRenderer.invoke('nextbrowser:duplicate', id),
  getLayout: () => ipcRenderer.invoke('nextbrowser:getLayout'),
  saveLayout: (data) => ipcRenderer.invoke('nextbrowser:saveLayout', data),
  openExternal: (url) => ipcRenderer.invoke('nextbrowser:openExternal', url),
  clearSession: (partition) => ipcRenderer.invoke('nextbrowser:clearSession', partition),
  capture: () => ipcRenderer.invoke('nextbrowser:capture'),
});
