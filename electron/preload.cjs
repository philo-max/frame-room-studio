const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('frameRoomDesktop', {
  isDesktop: true,
  checkServices: () => ipcRenderer.invoke('pipeline:check-services'),
  runPipeline: (payload) => ipcRenderer.invoke('pipeline:run', payload),
  cancelPipeline: () => ipcRenderer.invoke('pipeline:cancel'),
  openPath: (targetPath) => ipcRenderer.invoke('pipeline:open-path', targetPath),
  revealPath: (targetPath) => ipcRenderer.invoke('pipeline:reveal-path', targetPath),
  onPipelineLog: (listener) => {
    const handler = (_event, entry) => listener(entry);
    ipcRenderer.on('pipeline:log', handler);
    return () => ipcRenderer.removeListener('pipeline:log', handler);
  },
});
