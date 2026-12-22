export function materialKind(entry) {
    if (!entry.sourceFile || /^recording[-_ .]/i.test(entry.sourceFile)) return 'Запись';
    return /\.(mp4|mov|avi|mkv|webm|m4v)$/i.test(entry.sourceFile) ? 'Видео' : 'Аудио';
}

export function displayTitle(entry) {
    const title = entry.title || '';
    if (entry.titleEdited || (title && !/^Transcription \d/.test(title))) return title;
    return entry.sourceFile || 'Запись ' + new Date(entry.date).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
}

export function summaryParts(summary = '') {
    const lines = String(summary || '').split(/\r?\n/);
    const start = lines.findIndex(line => /^(следующие шаги|action items):?$/i.test(line.trim()));
    const tasks = start < 0 ? [] : lines.slice(start + 1).filter(line => /^\s*[•*-]\s+/.test(line))
        .map(line => line.replace(/^\s*[•*-]\s+/, '').trim()).filter(Boolean);
    return { text: tasks.length ? lines.slice(0, start).join('\n').trim() : summary, tasks };
}

export function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
}

export function button(text, onClick) {
    const node = el('button', text);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
}

export const byId = id => document.getElementById(id);

function storage(id) {
    return 'studio.material.' + id;
}

function read(id) {
    return JSON.parse(localStorage.getItem(storage(id)) || '{}');
}

function write(id, fields) {
    localStorage.setItem(storage(id), JSON.stringify({ ...read(id), ...fields }));
}

function options(select, values) {
    const selected = select.value;
    const choices = new Set(values.filter(Boolean));
    if (selected) choices.add(selected);
    select.replaceChildren(select.options[0], ...Array.from(choices).sort().map(v => new Option(v, v)));
    select.value = selected;
}

function matches(entry, kind, meta) {
    switch (kind) {
    case 'Избранное': return meta.star;
    case 'В базе': return !!entry.knowledge;
    case 'Без саммари': return !entry.summary;
    case 'Незавершённые': return entry.partial;
    default: return !kind || materialKind(entry) === kind;
    }
}

export class StudioLibrary {
    constructor(app, library) {
        this.app = app;
        this.library = library;
        this.api = window.electronAPI.transcriptions;
        this.filters = ['studio-kind', 'studio-model', 'studio-collection'].map(byId);
    }

    setupLibrary() {
        let debounce;
        this.library.searchInput.oninput = () => {
            clearTimeout(debounce);
            debounce = setTimeout(() => this.library.search(), 230);
        };
        byId('studio-filters').onclick = event => {
            const panel = byId('studio-filters-body');
            panel.hidden = !panel.hidden;
            event.currentTarget.setAttribute('aria-expanded', String(!panel.hidden));
        };
        for (const filter of this.filters) filter.onchange = () => this.results(this.library.entries);
        byId('studio-star').onclick = () => {
            const id = this.library.currentEntry?.id;
            if (!id) return;
            write(id, { star: !read(id).star });
            this.star(id);
            this.results(this.library.entries);
        };
        for (const field of ['folder', 'notes']) {
            byId('studio-' + field).oninput = event => {
                const id = this.library.currentEntry?.id;
                if (!id) return;
                try {
                    write(id, { [field]: event.target.value });
                    byId('studio-note-status').textContent = 'Сохранено на этом устройстве';
                } catch (error) {
                    byId('studio-note-status').textContent = 'Не удалось сохранить заметку. ' + error.message;
                }
            };
        }
        byId('studio-folder').onchange = () => this.results(this.library.entries);
        byId('studio-copy-summary').onclick = async () => {
            const summary = this.library.currentEntry?.summary;
            if (summary) {
                await navigator.clipboard.writeText(summary);
                this.status.updateStatus('Итоги скопированы');
            }
        };
        byId('studio-tasks-open').onclick = () => this.allTasks();
        byId('studio-tasks-close').onclick = () => this.switchTab('library');
    }

    clearFilters() {
        for (const select of this.filters) select.value = '';
    }

    results(entries) {
        const [kind, model, folder] = this.filters;
        const rows = entries.map(entry => ({ entry, meta: read(entry.id) }));
        options(model, entries.map(entry => entry.model));
        options(folder, rows.map(row => row.meta.folder?.trim()));
        const nodes = [];
        let day;
        for (const { entry, meta } of rows) {
            if (!matches(entry, kind.value, meta) || (folder.value && meta.folder?.trim() !== folder.value) ||
                (model.value && entry.model !== model.value)) continue;
            const date = new Date(entry.date);
            const group = date.toLocaleDateString('ru', { day: 'numeric', month: 'long', year: 'numeric' });
            if (day !== group) {
                nodes.push(el('h4', group, 'studio-date'));
                day = group;
            }
            const item = button('', () => this.open(entry.id));
            item.dataset.id = entry.id;
            item.className = 'library-result-item';
            item.classList.toggle('active', this.library.currentEntryId === entry.id);
            const state = this.library.callJobs.get(entry.id)?.message || (entry.partial ? 'Не завершено' :
                entry.knowledge ? 'В базе' : entry.summary ? 'С итогами' : '');
            const time = date.toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
            item.append(el('span', (meta.star ? '★ ' : '') + displayTitle(entry), 'library-result-title'),
                el('small', [materialKind(entry), time, state].filter(Boolean).join(' · ')));
            if (meta.folder) item.append(el('small', meta.folder));
            nodes.push(item);
        }
        this.library.resultsEl.replaceChildren(...(nodes.length ? nodes : [el('p', 'Нет подходящих материалов', 'library-empty')]));
    }

    star(id) {
        const selected = !!read(id).star;
        byId('studio-star').textContent = selected ? '★' : '☆';
        byId('studio-star').setAttribute('aria-pressed', String(selected));
    }

    notes(entry) {
        const meta = read(entry.id);
        this.star(entry.id);
        byId('studio-folder').value = meta.folder || '';
        byId('studio-notes').value = meta.notes || '';
        byId('studio-note-status').textContent = '';
    }

    forget(id) {
        localStorage.removeItem(storage(id));
        this.ai.forget?.(id);
        this.proofreading.errors.delete(id);
        this.profiles.drafts.delete('history:' + id);
        if (this.editing?.id === id) this.app.controllers.transcription.clearDraft(true);
    }

    actions(entry) {
        const tasks = summaryParts(entry.summary).tasks;
        if (!tasks.length) return [];
        const done = read(entry.id).done || [];
        return tasks.map(text => {
            const task = el('label', undefined, 'studio-task');
            const check = el('input');
            check.type = 'checkbox';
            check.checked = done.includes(text);
            check.onchange = () => {
                const previous = read(entry.id).done || [];
                write(entry.id, { done: check.checked ? [...new Set([...previous, text])] : previous.filter(t => t !== text) });
            };
            task.append(check, el('span', text));
            return task;
        });
    }

    summary(entry) {
        byId('studio-stale').hidden = !entry.summary || !entry.summaryVersionId ||
            entry.summaryVersionId === (entry.primaryVersionId || 'original');
        this.library.detailSummary.textContent = summaryParts(entry.summary).text || (entry.summary ? '' : 'Саммари ещё нет.');
        const tasks = this.actions(entry);
        byId('studio-actions').replaceChildren(...(tasks.length ? [el('h3', 'Следующие шаги'), ...tasks] : []));
        byId('studio-copy-summary').hidden = !entry.summary;
    }

    async allTasks() {
        const taskList = byId('studio-task-list');
        byId('studio-questions').hidden = true;
        byId('studio-tasks').hidden = false;
        this.stopPlayer();
        taskList.textContent = 'Загрузка…';
        try {
            const { entries, error } = await this.api.list({});
            if (error) throw new Error(error);
            const nodes = [];
            for (const entry of entries) {
                const tasks = this.actions(entry);
                if (tasks.length) nodes.push(button(displayTitle(entry), () => this.open(entry.id, 'summary')), ...tasks);
            }
            taskList.replaceChildren(...(nodes.length ? nodes : [el('p', 'В саммари пока нет следующих шагов.')]));
        } catch (error) {
            taskList.textContent = error.message;
        }
    }
}
