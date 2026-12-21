import { byId, el, button } from './StudioLibrary.js';

export class StudioQueue {
    constructor(studio) {
        this.studio = studio;
        this.items = [];
        this.target = byId('studio-target-select');
        this.target.onchange = () => {
            this.selected = this.items.find(item => item.path === this.target.value);
            if (this.selected) this.selected.profileKey = 'upload:' + this.selected.path;
            this.render();
        };
        byId('studio-target-reset').onclick = () => {
            this.resetTarget(this.selected);
            this.render();
        };
        this.uploader = studio.app.controllers.fileUpload;
        byId('studio-submit').onclick = () => this.submit();
        byId('studio-queue-link').onclick = () => studio.switchTab('upload');
        document.addEventListener('dragover', event => {
            if (event.dataTransfer.types.includes('Files')) event.preventDefault();
        });
        document.addEventListener('drop', async event => {
            if (!event.dataTransfer.files.length || event.target.closest('#file-upload')) return;
            event.preventDefault();
            for (const file of Array.from(event.dataTransfer.files)) {
                try {
                    const path = await window.electronAPI.authorizeDroppedFile(file);
                    await this.uploader.handleFileUpload(path);
                } catch (error) {
                    studio.status.showError(error.message);
                }
            }
        });
    }

    add(path) {
        if (!this.items.some(item => item.path === path && !item.id)) {
            this.items.push({ path, name: path.split(/[\\/]/).pop() });
        }
        this.studio.switchTab('upload');
        this.render();
    }

    resetTarget(item) {
        if (item?.profileKey) {
            this.studio.profiles.drafts.delete(item.profileKey);
            delete item.profileKey;
        }
        if (this.selected === item) this.selected = null;
    }

    syncTarget() {
        const pending = this.items.filter(item => !item.id && !item.state);
        if (!pending.includes(this.selected)) this.selected = null;
        byId('studio-target').hidden = this.studio.tab !== 'upload' ||
            (pending.length < 2 && !pending.some(item => item.profileKey));
        byId('studio-target-reset').hidden = !this.selected;
        this.target.replaceChildren(new Option('Очередь · общие параметры', ''),
            ...pending.map(item => new Option((item.profileKey ? '• ' : '') + item.name, item.path)));
        this.target.value = this.selected?.path || '';
        if (this.studio.tab === 'upload') this.studio.profiles.setContext(this.selected?.profileKey || 'upload');
    }

    async submit() {
        for (const item of this.items) {
            if (!item.id && !item.state) {
                item.options = this.studio.profiles.getOptions(item.profileKey || 'upload');
                item.proofread = this.studio.proofreading?.snapshot('upload');
                item.state = 'В очереди';
            }
        }
        this.render();
        if (this.running) return;
        this.running = true;
        try {
            let item;
            while ((item = this.items.find(row => row.state === 'В очереди'))) {
                if (this.studio.busy()) {
                    this.studio.status.updateStatus('Дождитесь завершения активной записи или обработки');
                    break;
                }
                item.state = 'Расшифровка…';
                this.render();
                try {
                    const result = await this.uploader.processFile(item.path, item.options, item.proofread);
                    if (result?.canceled) {
                        item.state = 'Остановлено';
                        break;
                    }
                    if (!result?.success || !result.historyId) throw new Error(result?.error || 'Нет записи в библиотеке');
                    this.resetTarget(item);
                    if (result.partial || result.status === 'partial') {
                        item.id = result.historyId;
                        item.state = 'Не завершено';
                    } else {
                        this.items = this.items.filter(row => row !== item);
                    }
                } catch (error) {
                    item.state = 'Ошибка. ' + error.message;
                }
            }
        } finally {
            this.running = false;
            for (const row of this.items) if (row.state === 'В очереди') row.state = '';
            this.render();
        }
    }

    render() {
        this.syncTarget();
        const active = this.items.filter(item => !item.id);
        const link = byId('studio-queue-link');
        link.hidden = !this.items.length;
        link.textContent = 'Очередь · ' + this.items.length;
        byId('studio-imports').hidden = !this.items.length;
        byId('studio-submit').disabled = !active.some(item => !item.state) || this.running;
        const rows = this.items.map(item => {
            const row = el('div', undefined, 'studio-file');
            const bar = el('div', undefined, 'studio-row');
            row.append(el('strong', item.name), bar);
            if (item.profileKey) bar.append(el('small', 'Свои параметры'));
            if (item.state) bar.append(el('span', item.state));
            if (item.id) {
                bar.append(button('Открыть', () => this.studio.open(item.id)));
            } else if (!this.running && item.state) {
                bar.append(button('Повторить', () => {
                    item.state = '';
                    this.render();
                }));
            }
            if (item.state !== 'Расшифровка…') {
                bar.append(button('Убрать', () => {
                    this.resetTarget(item);
                    this.items = this.items.filter(row => row !== item);
                    this.render();
                }));
            }
            return row;
        });
        byId('studio-files').replaceChildren(...rows);
    }
}
