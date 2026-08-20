const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('myflow', {
  list: () => ipcRenderer.invoke('myflow:list'),
  create: (data) => ipcRenderer.invoke('myflow:create', data),
  update: (data) => ipcRenderer.invoke('myflow:update', data),
  remove: (id) => ipcRenderer.invoke('myflow:delete', id),
  duplicate: (id) => ipcRenderer.invoke('myflow:duplicate', id),
  getLayout: () => ipcRenderer.invoke('myflow:getLayout'),
  saveLayout: (data) => ipcRenderer.invoke('myflow:saveLayout', data),
  openExternal: (url) => ipcRenderer.invoke('myflow:openExternal', url),
  clearSession: (siteId) => ipcRenderer.invoke('myflow:clearSession', siteId),
});
