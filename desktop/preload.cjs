const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("eMezaDesktop", Object.freeze({
  getInitialServer: () => ipcRenderer.invoke("server:initial-value"),
  saveServer: (value) => ipcRenderer.invoke("server:save", value),
}));
