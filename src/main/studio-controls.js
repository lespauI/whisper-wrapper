const { Menu, Notification, Tray, nativeImage } = require('electron');

function setupStudioControls(window, startUrl) {
    const contents = window.webContents;
    let tray;
    let timer;
    let elapsed = 0;
    let since;
    let paused;
    const show = () => {
        if (window.isDestroyed()) return;
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
    };
    const trusted = frame => !!frame && frame === contents.mainFrame && frame.url.split('#')[0] === new URL(startUrl).href;
    const stop = () => {
        clearInterval(timer);
        tray?.destroy();
        tray = null;
        elapsed = 0;
        since = null;
    };
    const tick = () => {
        const seconds = Math.floor((elapsed + (since ? Date.now() - since : 0)) / 1000);
        const time = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
        tray.setTitle((paused ? 'Ⅱ ' : '● ') + time, { fontType: 'monospacedDigit' });
    };
    const control = action => {
        if (!contents.isDestroyed() && trusted(contents.mainFrame)) contents.send('studio:control', action);
    };
    contents.ipc.handle('studio:recording', (event, active, isPaused) => {
        if (!trusted(event.senderFrame) || typeof active !== 'boolean' || typeof isPaused !== 'boolean') throw new Error('Invalid recording state');
        if (process.platform !== 'darwin') return;
        if (!active) return stop();
        if (tray && paused === isPaused) return;
        if (!tray) {
            tray = new Tray(nativeImage.createEmpty());
            tray.setToolTip('Whisper Studio');
            timer = setInterval(tick, 1000);
        }
        if (since) elapsed += Date.now() - since;
        paused = isPaused;
        since = paused ? null : Date.now();
        tick();
        tray.setContextMenu(Menu.buildFromTemplate([
            { label: 'Открыть Whisper Studio', click: show },
            { label: paused ? 'Продолжить' : 'Пауза', click: () => control(paused ? 'resume' : 'pause') },
            { label: 'Остановить запись', click: () => control('stop') }
        ]));
    });
    contents.ipc.handle('studio:ready', (event, kind) => {
        if (!trusted(event.senderFrame) || !['summary', 'transcript'].includes(kind)) throw new Error('Invalid completion type');
        if (window.isFocused() || !Notification.isSupported()) return;
        const body = kind === 'summary' ? 'Итоги встречи готовы' : 'Расшифровка готова';
        const notification = new Notification({ title: 'Whisper Studio', body });
        notification.once('click', show);
        notification.show();
    });
    contents.on('did-start-loading', stop);
    contents.once('destroyed', stop);
    return control;
}

module.exports = setupStudioControls;
