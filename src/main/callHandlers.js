const path = require('path');
const { ipcMain, desktopCapturer, Notification, BrowserWindow, screen } = require('electron');
const { MeetingWatcher } = require('../services/yabMeetings');

function setupCallHandlers(window, startUrl, library) {
    const contents = window.webContents;
    const trusted = frame => frame && frame === contents.mainFrame && frame.url.split('#')[0] === new URL(startUrl).href;
    const handle = (channel, action) => ipcMain.handle(channel, (event, ...args) => {
        if (!trusted(event.senderFrame)) throw new Error('Untrusted caller');
        return action(...args);
    });

    contents.session.setDisplayMediaRequestHandler(async (request, callback) => {
        if (!trusted(request.frame) || !request.userGesture || !request.audioRequested || !request.videoRequested) {
            return callback({});
        }
        let source;
        try {
            [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
        } catch {
            return callback({});
        }
        callback(source && trusted(request.frame) ? { video: source, audio: 'loopback' } : {});
    });

    let reminder;
    let pendingProvider;
    const closeReminder = () => {
        pendingProvider = null;
        reminder?.close();
        reminder = null;
    };
    const showApp = () => {
        if (window.isDestroyed()) return;
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
    };
    const watcher = new MeetingWatcher(state => {
        if (!watcher.tracked) closeReminder();
        if (contents.isDestroyed() || !trusted(contents.mainFrame)) return;
        if (state.notify) pendingProvider = state.provider;
        contents.send('calls:status', state);
    });

    handle('calls:recording', active => {
        if (typeof active !== 'boolean') throw new Error('Invalid recording state');
        closeReminder();
        watcher.setRecording(active);
    });

    handle('calls:reminder', async reason => {
        const stopping = reason === 'quiet' || reason === 'closed';
        if (!stopping && typeof reason !== 'boolean') throw new Error('Invalid reminder setting');
        if (!reason) return closeReminder();
        const provider = stopping ? watcher.tracked?.provider : pendingProvider;
        if (!provider || (reason === 'closed' && !watcher.tracked.closed)) return;
        closeReminder();
        const query = stopping ? { provider, reason } : { provider };
        const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
        const width = 356;
        const popup = new BrowserWindow({
            width, height: 176, x: workArea.x + workArea.width - width - 18, y: workArea.y + 18,
            frame: false, show: false, resizable: false, alwaysOnTop: true, skipTaskbar: true,
            backgroundColor: '#fcfbff', acceptFirstMouse: true,
            webPreferences: {
                preload: path.join(__dirname, 'meeting-reminder-preload.js'),
                sandbox: true, contextIsolation: true, nodeIntegration: false
            }
        });
        reminder = popup;
        popup.once('closed', () => {
            if (reminder === popup) reminder = null;
        });
        popup.webContents.on('will-navigate', event => event.preventDefault());
        popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        popup.webContents.ipc.once('reminder:choice', async (event, action) => {
            if (reminder !== popup || event.senderFrame !== popup.webContents.mainFrame) return;
            closeReminder();
            if (contents.isDestroyed() || !trusted(contents.mainFrame)) return;
            if (stopping) {
                contents.send('calls:status', { choice: action === 'stop' ? 'stop' : 'continue' });
                return;
            }
            if (action !== 'record') {
                contents.send('calls:status', { active: false });
                return;
            }
            showApp();
            try {
                await contents.mainFrame.executeJavaScript('document.getElementById("call-record").click()', true);
            } catch {
                if (!contents.isDestroyed()) contents.send('calls:status', { error: 'Не удалось начать запись. Откройте Record Audio.' });
            }
        });
        try {
            await popup.loadFile(path.join(__dirname, 'meeting-reminder.html'), { query });
            if (reminder !== popup) return;
            if (process.platform === 'darwin') {
                popup.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
            }
            popup.showInactive();
        } catch (error) {
            if (reminder !== popup) return;
            closeReminder();
            if (!Notification.isSupported()) throw error;
            const body = stopping ? 'Встреча закончилась? Проверьте запись в Whisper Wrapper.' : 'Записать встречу? Откройте Whisper Wrapper.';
            reminder = new Notification({ title: provider + ' в Yab', body });
            reminder.on('click', showApp);
            reminder.show();
        }
    });
    const stop = () => {
        watcher.stop();
        closeReminder();
    };
    handle('calls:watch', enabled => {
        if (typeof enabled !== 'boolean') throw new Error('Invalid meeting detection setting');
        stop();
        if (enabled) watcher.start();
    });
    contents.on('did-start-loading', stop);
    contents.once('destroyed', stop);
    handle('calls:domains', () => library.domains());
    handle('calls:models', () => library.models());
    handle('calls:studio-settings', id => library.studioSettings(id));
    handle('calls:cancel', (id, kind) => library.cancel(id, kind));
    handle('calls:proofread', async (id, options) => {
        const started = Date.now();
        const frame = contents.mainFrame;
        let timer;
        const log = message => process.stdout.write('[Studio] ' + new Date().toISOString() + ' ' + message + '\n');
        const report = ({ stage, part, total }) => {
            clearInterval(timer);
            const since = Date.now();
            const update = () => {
                const seconds = Math.floor((Date.now() - since) / 1000);
                const elapsed = seconds ? ' · ждём ответ ' + seconds + ' с' : '';
                const message = stage + ' · часть ' + part + ' из ' + total + ' · ' + options.model + elapsed;
                log('Codex ' + message + ' · ' + options.effort);
                if (!contents.isDestroyed() && trusted(frame)) contents.send('calls:proofread-progress', { id, message });
            };
            timer = setInterval(update, 30000);
            update();
        };
        let outcome = 'ошибка';
        try {
            const result = await library.proofread(id, options, report);
            outcome = result.canceled ? 'отменено' : 'версия сохранена';
            return result;
        } finally {
            clearInterval(timer);
            log('Вычитка Codex · ' + outcome + ' · ' + Math.round((Date.now() - started) / 1000) + ' с');
        }
    });
    handle('calls:studio-run', (id, options) => library.studioRun(id, options));
    handle('calls:ask', options => library.ask(options));
    handle('calls:preview', (id, action, domain, context) => library.preview(id, action, domain, context));
    handle('calls:summarize', (id, model) => library.summarize(id, model));
    handle('calls:save', (id, domain, context, model) => library.save(id, domain, context, model));
}

module.exports = setupCallHandlers;
