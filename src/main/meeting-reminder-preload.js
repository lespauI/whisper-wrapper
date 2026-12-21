const { ipcRenderer } = require('electron');

window.addEventListener('DOMContentLoaded', () => {
    const query = new URLSearchParams(location.search);
    const provider = query.get('provider');
    const reason = query.get('reason');
    if (reason) {
        document.querySelector('h1').textContent = 'Остановить запись?';
        document.querySelector('p').textContent = reason === 'closed' ? 'Вкладка встречи закрыта' : 'Уже минуту не слышно разговора';
        document.getElementById('skip').textContent = 'Продолжить';
        document.getElementById('record').textContent = 'Остановить';
        document.body.classList.add('ending');
    }
    document.getElementById('provider').textContent = provider + ' в Yab';
    for (const action of ['record', 'skip']) {
        document.getElementById(action).addEventListener('click', event => {
            if (event.isTrusted) ipcRenderer.send('reminder:choice', reason && action === 'record' ? 'stop' : action);
        });
    }
    window.addEventListener('keydown', event => {
        if (event.key === 'Escape') ipcRenderer.send('reminder:choice', 'skip');
    });
});
