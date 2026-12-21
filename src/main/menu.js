const { Menu, shell, app, dialog } = require('electron');

const isMac = process.platform === 'darwin';

module.exports = control => Menu.buildFromTemplate([
    // App menu (macOS)
    ...(isMac ? [{
        label: app.getName(),
        submenu: [
            { role: 'about' },
            { type: 'separator' },
            {
                label: 'Preferences...',
                accelerator: 'Cmd+,',
                click: () => control('settings')
            },
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideothers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' }
        ]
    }] : []),

    // File menu
    {
        label: 'File',
        submenu: [
            {
                label: 'Open Audio File...',
                accelerator: 'CmdOrCtrl+O',
                click: () => control('open')
            },
            { type: 'separator' },
            {
                label: 'Save Transcription...',
                accelerator: 'CmdOrCtrl+S',
                click: () => control('save')
            },
            {
                label: 'Export As...',
                submenu: [
                    {
                        label: 'Text File (.txt)',
                        click: () => control('txt')
                    },
                    {
                        label: 'Markdown (.md)',
                        click: () => control('md')
                    }
                ]
            },
            { type: 'separator' },
            ...(isMac ? [] : [{ role: 'quit' }])
        ]
    },

    // Edit menu
    {
        label: 'Edit',
        submenu: [
            { role: 'undo' },
            { role: 'redo' },
            { type: 'separator' },
            { role: 'cut' },
            { role: 'copy' },
            { role: 'paste' },
            ...(isMac ? [
                { role: 'pasteAndMatchStyle' },
                { role: 'delete' },
                { role: 'selectAll' },
                { type: 'separator' },
                {
                    label: 'Speech',
                    submenu: [
                        { role: 'startSpeaking' },
                        { role: 'stopSpeaking' }
                    ]
                }
            ] : [
                { role: 'delete' },
                { type: 'separator' },
                { role: 'selectAll' }
            ])
        ]
    },

    // Record menu
    {
        label: 'Record',
        submenu: [
            {
                label: 'Start Recording',
                accelerator: 'CmdOrCtrl+R',
                click: () => control('start')
            },
            {
                label: 'Stop Recording',
                accelerator: 'CmdOrCtrl+Shift+R',
                click: () => control('stop')
            },
            { type: 'separator' },
            {
                label: 'Recording Settings...',
                click: () => control('record-settings')
            }
        ]
    },

    // View menu
    {
        label: 'View',
        submenu: [
            { role: 'reload', accelerator: 'CmdOrCtrl+Alt+R' },
            { role: 'forceReload', accelerator: 'CmdOrCtrl+Shift+Alt+R' },
            { role: 'toggleDevTools' },
            { type: 'separator' },
            { role: 'resetZoom' },
            { role: 'zoomIn' },
            { role: 'zoomOut' },
            { type: 'separator' },
            { role: 'togglefullscreen' }
        ]
    },

    // Window menu
    {
        label: 'Window',
        submenu: [
            { role: 'minimize' },
            { role: 'close' },
            ...(isMac ? [
                { type: 'separator' },
                { role: 'front' },
                { type: 'separator' },
                { role: 'window' }
            ] : [])
        ]
    },

    // Help menu
    {
        role: 'help',
        submenu: [
            {
                label: 'About Whisper Wrapper',
                click: async () => {
                    await dialog.showMessageBox({
                        type: 'info',
                        title: 'About Whisper Wrapper',
                        message: 'Whisper Wrapper',
                        detail: `Version: ${app.getVersion()}\n\nA user-friendly interface for OpenAI's Whisper speech-to-text model.`
                    });
                }
            },
            {
                label: 'Learn More',
                click: async () => {
                    await shell.openExternal('https://github.com/your-username/whisper-wrapper');
                }
            },
            { type: 'separator' },
            {
                label: 'Report Issue',
                click: async () => {
                    await shell.openExternal('https://github.com/your-username/whisper-wrapper/issues');
                }
            }
        ]
    }
]);