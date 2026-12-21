const { app, BrowserWindow, Menu } = require('electron');
const path = require('path');
// Check if we're in development mode
// Force production mode if NODE_ENV is explicitly set to production
const isDev = process.env.NODE_ENV === 'production' ? false : (process.env.NODE_ENV === 'development' || !app.isPackaged);
const IPCHandlers = require('./ipcHandlers');
const RefinementHandlers = require('./refinementHandlers');
const config = require('../config');
const setupCallHandlers = require('./callHandlers');
const CallLibrary = require('../services/callLibrary');

// Keep a global reference of the window object
let mainWindow;
let isQuitting = false;

function createWindow() {
    // Create the browser window
    mainWindow = new BrowserWindow({
        width: 1200,
        height: 800,
        minWidth: 800,
        minHeight: 600,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            enableRemoteModule: false,
            preload: path.join(__dirname, 'preload.js')
        },
        icon: path.join(__dirname, '../renderer/assets/icons/app-icon.png'),
        show: false,
        titleBarStyle: 'default'
    });

    // Load the app
    const startUrl = isDev
        ? 'http://localhost:3000' 
        : `file://${path.join(__dirname, '../renderer/dist/index.html')}`;
    
    console.log(`🔧 Environment: NODE_ENV=${process.env.NODE_ENV}, isDev=${isDev}, isPackaged=${app.isPackaged}`);
    console.log(`🌐 Loading URL: ${startUrl}`);
  
    mainWindow.webContents.on('will-navigate', (event, url) => {
        if (url.split('#')[0] !== new URL(startUrl).href) event.preventDefault();
    });
    mainWindow.loadURL(startUrl);

    // Show window when ready to prevent visual flash
    mainWindow.once('ready-to-show', () => {
        mainWindow.show();
    
        // Open DevTools in development
        if (isDev) {
            mainWindow.webContents.openDevTools();
        }
    });

    // Emitted when the window is closed
    mainWindow.on('closed', () => {
        mainWindow = null;
    });

    // Handle window controls on macOS
    mainWindow.on('close', (event) => {
        if (process.platform === 'darwin' && !isQuitting) {
            event.preventDefault();
            mainWindow.hide();
        }
    });
    return startUrl;
}

app.on('before-quit', () => {
    isQuitting = true;
});

// This method will be called when Electron has finished initialization
app.whenReady().then(() => {
    const startUrl = createWindow();

    // Initialize IPC handlers
    const handlers = new IPCHandlers(mainWindow);
    const control = require('./studio-controls')(mainWindow, startUrl);
    setupCallHandlers(mainWindow, startUrl, new CallLibrary(handlers.transcriptionStoreService));
    
    // Initialize Refinement handlers
    new RefinementHandlers();

    // Set up application menu
    const menu = require('./menu')(control);
    Menu.setApplicationMenu(menu);

    // Temporary: log VAD configuration to confirm presence/persistence during startup
    try {
        // Prefer dot-path getter if available
        const vadCfg = typeof config.get === 'function' ? config.get('vad') : (config.vad || {});
        const silenceIndicator = typeof config.get === 'function' ? config.get('recording.silenceIndicator') : (config.recording && config.recording.silenceIndicator);
        console.log('🗣️ VAD config at startup:', vadCfg);
        console.log('🔇 Recording.silenceIndicator:', silenceIndicator);
    } catch (e) {
        console.warn('VAD config log skipped:', e && e.message);
    }

    app.on('activate', () => {
    // On macOS, re-create window when dock icon is clicked
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow();
        } else if (mainWindow) {
            mainWindow.show();
        }
    });
});

// Quit when all windows are closed
app.on('window-all-closed', () => {
    // On macOS, keep app running even when all windows are closed
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

// Security: Prevent new window creation
app.on('web-contents-created', (event, contents) => {
    contents.on('new-window', (event) => {
        event.preventDefault();
    });
});

// Handle app protocol for deep linking (future feature)
app.setAsDefaultProtocolClient('whisper-wrapper');
