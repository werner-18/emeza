import { app, BrowserWindow, ipcMain, Menu, shell } from "electron";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const directory = path.dirname(fileURLToPath(import.meta.url));
const configurePage = pathToFileURL(path.join(directory, "configure.html")).href;
const settingsFile = path.join(app.getPath("userData"), "settings.json");
const developmentUrl = process.env.VITE_DEV_SERVER_URL || "http://localhost:5180";
let mainWindow;
let activeServerUrl = null;
let configurationError = "";

function validateServerUrl(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("Enter the HTTPS address of your E-Meza server.");
  }

  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("Enter a valid server address, such as https://e-meza.example.com.");
  }

  const isLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback))
    || url.username
    || url.password
    || url.pathname !== "/"
    || url.search
    || url.hash
  ) {
    throw new Error("Use an HTTPS server address. HTTP is allowed only for a local development server.");
  }

  return url.origin;
}

async function readSavedServerUrl() {
  try {
    const settings = JSON.parse(await readFile(settingsFile, "utf8"));
    return validateServerUrl(settings.serverUrl);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    configurationError = error instanceof SyntaxError
      ? "The saved server settings could not be read. Enter the server address again."
      : error.message;
    console.error("Could not load the saved E-Meza server address:", error);
    return null;
  }
}

function showConfigurationPage() {
  activeServerUrl = null;
  return mainWindow.loadFile(path.join(directory, "configure.html"));
}

async function openServer() {
  const configuredUrl = process.env.E_MEZA_SERVER_URL;
  const savedUrl = await readSavedServerUrl();
  const candidate = savedUrl || configuredUrl || (app.isPackaged ? null : developmentUrl);

  if (!candidate) return showConfigurationPage();

  try {
    activeServerUrl = validateServerUrl(candidate);
  } catch (error) {
    configurationError = error.message;
    console.error("The configured E-Meza server address is invalid:", error);
    return showConfigurationPage();
  }

  configurationError = "";
  return mainWindow.loadURL(activeServerUrl);
}

async function showServerSettings() {
  if (activeServerUrl) {
    try {
      await mainWindow.webContents.executeJavaScript("sessionStorage.clear()");
    } catch (error) {
      console.error("Could not clear the previous E-Meza session:", error);
    }
  }
  await showConfigurationPage();
}

function isAllowedNavigation(candidate) {
  if (!activeServerUrl && candidate === configurePage) return true;
  if (!activeServerUrl) return false;
  try {
    return new URL(candidate).origin === new URL(activeServerUrl).origin;
  } catch {
    return false;
  }
}

function openExternal(candidate) {
  try {
    const url = new URL(candidate);
    if (url.protocol === "https:" || url.protocol === "http:" || url.protocol === "mailto:") {
      shell.openExternal(url.href).catch((error) => {
        console.error("Could not open the external link:", error);
      });
    }
  } catch (error) {
    console.error("Rejected an invalid external link:", error);
  }
}

function installApplicationMenu() {
  const settingsItem = { label: "Change server address…", click: showServerSettings };
  const template = [
    ...(process.platform === "darwin" ? [{
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        settingsItem,
        { type: "separator" },
        { role: "quit" },
      ],
    }] : []),
    {
      label: "File",
      submenu: [
        settingsItem,
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "View",
      submenu: [{ role: "reload" }, { role: "togglefullscreen" }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 850,
    minWidth: 360,
    minHeight: 560,
    show: false,
    webPreferences: {
      preload: path.join(directory, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.webContents.on("will-navigate", (event, candidate) => {
    if (!isAllowedNavigation(candidate)) event.preventDefault();
  });
  mainWindow.webContents.on("will-redirect", (event, candidate) => {
    if (!isAllowedNavigation(candidate)) event.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: "deny" };
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  installApplicationMenu();
  void openServer().catch(async (error) => {
    configurationError = "Could not connect to that server. Check the address and your internet connection.";
    console.error("Could not load the E-Meza server:", error);
    try {
      await showConfigurationPage();
    } catch (configurationPageError) {
      console.error("Could not open the server setup screen:", configurationPageError);
    }
  });
}

ipcMain.handle("server:initial-value", async (event) => {
  if (event.senderFrame?.url !== configurePage) {
    throw new Error("Server settings are available only in the setup screen.");
  }
  return {
    serverUrl: await readSavedServerUrl() || process.env.E_MEZA_SERVER_URL || "",
    error: configurationError,
  };
});

ipcMain.handle("server:save", async (event, value) => {
  if (event.senderFrame?.url !== configurePage) {
    throw new Error("Server settings are available only in the setup screen.");
  }
  const serverUrl = validateServerUrl(value);
  await writeFile(settingsFile, `${JSON.stringify({ serverUrl }, null, 2)}\n`, { mode: 0o600 });
  activeServerUrl = serverUrl;
  configurationError = "";
  try {
    await mainWindow.loadURL(serverUrl);
  } catch (error) {
    activeServerUrl = null;
    configurationError = "Could not connect to that server. Check the address and your internet connection.";
    console.error("Could not load the configured E-Meza server:", error);
    await showConfigurationPage();
    throw new Error(configurationError);
  }
  return true;
});

app.whenReady().then(createWindow).catch((error) => {
  console.error("Could not start E-Meza desktop:", error);
  app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
