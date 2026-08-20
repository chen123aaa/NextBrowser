const e = require('electron');
console.log('electron keys:', Object.keys(e).join(','));
console.log('app:', typeof e.app, 'ipcMain:', typeof e.ipcMain, 'BrowserWindow:', typeof e.BrowserWindow);
