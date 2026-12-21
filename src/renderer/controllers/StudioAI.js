const templatesKey = 'whisper.studioAI.templates';
const historyKey = id => 'whisper.studioAI.history.' + id;
const providerNames = { codex: 'Codex', claude: 'Claude', ollama: 'Ollama' };
const builtIns = [
    ['brief', 'Краткое резюме', 'Изложи основное в 3–5 пунктах на языке исходного текста. Укажи итог, если он прозвучал.'],
    ['meeting', 'Протокол встречи', 'Подготовь протокол на языке исходного текста. Выдели темы, принятые решения, договорённости и открытые вопросы. Пропусти пустые разделы.'],
    ['actions', 'Следующие шаги', 'Перечисли согласованные задачи на языке исходного текста. Добавь исполнителей и сроки, если они названы. Отдели предложения от обязательств.'],
    ['lecture', 'Конспект лекции', 'Составь учебный конспект на языке лекции. Выдели понятия, их определения, ход объяснения и примеры из лекции.'],
    ['cleanup', 'Чистовой текст', 'Исправь пунктуацию и явные ошибки распознавания. Удали слова-паразиты и повторы. Сохрани исходный язык, смысл, порядок реплик и неясные места.'],
    ['translation', 'Перевод', 'Переведи на английский. Сохрани структуру, имена и технические термины.'],
    ['custom', 'Свой запрос', '']
].map(([id, name, prompt]) => ({ id, name, revisions: [{ number: 1, prompt }] }));
const formatter = new Intl.DateTimeFormat('ru', { dateStyle: 'short', timeStyle: 'short' });

function formatDate(value) {
    const date = new Date(value);
    return value && Number.isFinite(date.getTime()) ? formatter.format(date) : '';
}

function setOptions(select, options, selected) {
    select.replaceChildren(...options.map(([value, name]) => new Option(name, value)));
    if (options.some(([value]) => value === selected)) select.value = selected;
}

function versionName(version) {
    const kinds = { original: 'Исходная расшифровка', edited: 'Правка', proofread: 'Вычитка Codex', reviewed: 'Частичная сверка с аудио', reprocessed: 'Повторная расшифровка', resumed: 'Продолженная расшифровка' };
    return [kinds[version.kind] || 'Версия', version.id !== 'original' && formatDate(version.date),
        version.partial && 'неполная'].filter(Boolean).join(' · ');
}

export class StudioAI {
    constructor(root = document.querySelector('#studio-ai'), api = window.electronAPI?.calls, storage = window.localStorage) {
        this.root = root;
        this.api = api;
        this.storage = storage;
        this.pending = new Set();
        this.discarded = new Set();
        this.unsaved = new Map();
        this.modelOverrides = {};
        this.loadSequence = 0;
        if (!root) return;

        root.innerHTML = `
            <p data-ai="empty">Выберите материал в библиотеке.</p>
            <form data-ai="form" hidden>
                <div class="studio-fields">
                    <label>Текст<select data-ai="version"></select></label>
                    <label>Провайдер<select data-ai="provider"></select></label>
                    <label>Модель<input data-ai="model" type="text" maxlength="100" required spellcheck="false" autocomplete="off"></label>
                    <label>Шаблон<select data-ai="template"></select></label>
                </div>
                <details>
                    <summary>Промпт и редакции шаблона</summary>
                    <label>Редакция шаблона<select data-ai="revision"></select></label>
                    <label>Промпт<textarea data-ai="prompt" rows="4" maxlength="10000" required></textarea></label>
                    <div class="studio-fields">
                        <label>Название шаблона<input data-ai="templateName" type="text" maxlength="80"></label>
                        <div>
                            <button type="button" data-ai="saveTemplate">Сохранить как шаблон</button>
                            <button type="button" data-ai="saveRevision" hidden>Сохранить редакцию</button>
                        </div>
                    </div>
                </details>
                <p data-ai="destination"></p>
                <label data-ai="remoteRow" hidden><input type="checkbox" data-ai="remote">Разрешить отправку выбранного текста и промпта провайдеру</label>
                <button class="studio-primary" type="submit" data-ai="run">Запустить</button>
            </form>
            <p data-ai="status" role="status" aria-live="polite" hidden></p>
            <section data-ai="history" hidden>
                <h3>История запусков</h3>
                <div class="studio-fields">
                    <label>Результат<select data-ai="result"></select></label>
                    <label>Сравнить с<select data-ai="compare"></select></label>
                </div>
                <div data-ai="outputs"></div>
            </section>`;
        this.nodes = Object.fromEntries([...root.querySelectorAll('[data-ai]')].map(node => [node.dataset.ai, node]));
        const { form, provider, model, template, revision, version, remote, saveTemplate, saveRevision, result, compare } = this.nodes;
        setOptions(provider, Object.entries(providerNames), 'codex');
        provider.addEventListener('change', () => this.updateModel());
        model.addEventListener('input', () => {
            this.modelOverrides[provider.value] = model.value;
            this.updateDestination();
        });
        version.addEventListener('change', () => this.updateDestination());
        remote.addEventListener('change', () => this.updateRunButton());
        template.addEventListener('change', () => this.loadTemplate());
        revision.addEventListener('change', () => this.loadRevision());
        this.nodes.prompt.addEventListener('input', () => this.updateRunButton());
        saveTemplate.addEventListener('click', () => this.saveTemplate(false));
        saveRevision.addEventListener('click', () => this.saveTemplate(true));
        result.addEventListener('change', () => this.renderHistory());
        compare.addEventListener('change', () => this.renderOutputs());
        form.addEventListener('submit', event => {
            event.preventDefault();
            this.run();
        });
        this.loadTemplates();
    }

    readList(key) {
        const stored = JSON.parse(this.storage.getItem(key) || '[]');
        return Array.isArray(stored) ? stored : [];
    }

    setStatus(message = '') {
        this.nodes.status.textContent = message;
        this.nodes.status.hidden = !message;
    }

    loadTemplates(selected = 'brief') {
        try {
            this.customTemplates = this.readList(templatesKey);
        } catch {
            this.customTemplates = [];
            this.setStatus('Не удалось прочитать сохранённые шаблоны.');
        }
        this.templates = [...builtIns, ...this.customTemplates];
        setOptions(this.nodes.template, this.templates.map(({ id, name }) => [id, name]), selected);
        this.loadTemplate();
    }

    loadTemplate() {
        const { template, revision, templateName, saveRevision } = this.nodes;
        const selected = this.templates.find(item => item.id === template.value);
        setOptions(revision, selected.revisions.slice().reverse().map(({ number }) => [String(number), 'Редакция ' + number]));
        revision.disabled = selected.revisions.length < 2;
        saveRevision.hidden = !this.customTemplates.includes(selected);
        templateName.value = saveRevision.hidden ? '' : selected.name;
        this.loadRevision();
    }

    loadRevision() {
        const { template, revision, prompt } = this.nodes;
        const selected = this.templates.find(item => item.id === template.value);
        prompt.value = selected.revisions.find(item => String(item.number) === revision.value).prompt;
        if (selected.id === 'custom') prompt.closest('details').open = true;
        this.updateRunButton();
    }

    saveTemplate(asRevision) {
        const { template, templateName, prompt } = this.nodes;
        const text = prompt.value.trim();
        const name = templateName.value.trim();
        if (!name || !text) {
            this.setStatus('Укажите название и промпт шаблона.');
            return;
        }
        try {
            const custom = this.readList(templatesKey);
            let id = template.value;
            if (asRevision) {
                const selected = custom.find(item => item.id === id);
                if (!selected) throw new Error('Шаблон недоступен.');
                selected.name = name;
                selected.revisions.push({ number: selected.revisions[selected.revisions.length - 1].number + 1, prompt: text });
            } else {
                id = crypto.randomUUID();
                custom.push({ id, name, revisions: [{ number: 1, prompt: text }] });
            }
            this.storage.setItem(templatesKey, JSON.stringify(custom));
            this.loadTemplates(id);
            this.setStatus('Шаблон сохранён.');
        } catch {
            this.setStatus('Не удалось сохранить шаблон.');
        }
    }

    async setEntry(entry) {
        if (!this.root) return;
        const { empty, form, history, version } = this.nodes;
        const changed = this.entryId !== entry?.id;
        const sequence = ++this.loadSequence;
        this.entryId = entry?.id;
        this.settings = null;
        if (!this.entryId) {
            empty.hidden = false;
            form.hidden = true;
            history.hidden = true;
            this.setStatus();
            return;
        }
        empty.hidden = true;
        if (changed) {
            form.hidden = true;
            this.setStatus('Загрузка версий текста…');
            this.loadTemplates();
            this.loadHistory();
        }
        this.updateRunButton();
        try {
            const settings = await this.api.studioSettings(entry.id);
            if (this.loadSequence !== sequence) return;
            this.settings = settings;
            const choices = settings.versions.map(item => [item.id, versionName(item)]);
            const keepVersion = !changed && this.primaryVersion === settings.primary && choices.some(([id]) => id === version.value);
            this.primaryVersion = settings.primary;
            const selected = keepVersion ? version.value : settings.primary;
            setOptions(version, choices, selected);
            form.hidden = !choices.length;
            this.setStatus(choices.length ? '' : 'У материала пока нет доступного текста.');
            this.updateModel();
        } catch (error) {
            if (this.loadSequence !== sequence) return;
            form.hidden = true;
            this.setStatus(error.message);
        }
    }

    forget(id) {
        this.unsaved.delete(id);
        if (this.pending.has(id)) this.discarded.add(id);
        if (this.entryId === id) this.setEntry(null);
        try {
            this.storage.removeItem(historyKey(id));
        } catch {
            this.setStatus('Не удалось удалить историю запусков.');
        }
    }

    updateModel() {
        const { provider, model } = this.nodes;
        model.value = this.modelOverrides[provider.value] ?? this.settings?.models[provider.value] ?? '';
        this.updateDestination();
    }

    updateDestination() {
        const { provider, model, remote, remoteRow, destination } = this.nodes;
        remote.checked = false;
        const local = provider.value === 'ollama' && this.settings?.ollamaLocal && !/(?:^|[-:])cloud(?:$|[-:])/i.test(model.value);
        remoteRow.hidden = Boolean(local);
        destination.textContent = local
            ? 'Запрос получит локальный сервер Ollama. Модель может использовать облако.'
            : 'Выбранный текст и промпт получит внешний провайдер ' + providerNames[provider.value] + '.';
        this.updateRunButton();
    }

    updateRunButton() {
        const { run, version, remote, remoteRow, model, prompt } = this.nodes;
        const running = this.pending.has(this.entryId);
        run.disabled = running || !this.settings || !version.value || !model.value.trim() || !prompt.value.trim() ||
            (!remoteRow.hidden && !remote.checked);
        run.textContent = running ? 'Обработка…' : 'Запустить';
    }

    async run() {
        const { provider, model, version, template, revision, prompt, remote, run } = this.nodes;
        if (run.disabled) return;
        const entryId = this.entryId;
        const options = { provider: provider.value, model: model.value.trim(), versionId: version.value,
            prompt: prompt.value.trim(), allowRemote: remote.checked };
        const selected = this.templates.find(item => item.id === template.value);
        const selectedRevision = selected.revisions.find(item => String(item.number) === revision.value);
        const metadata = { provider: options.provider, model: options.model, versionId: options.versionId, prompt: options.prompt,
            templateName: selected.name, revision: selectedRevision.number, edited: selectedRevision.prompt !== options.prompt,
            versionName: version.selectedOptions[0].textContent };
        this.pending.add(entryId);
        this.updateRunButton();
        this.setStatus('Провайдер обрабатывает запрос…');
        try {
            const response = await this.api.studioRun(entryId, options);
            if (this.discarded.has(entryId)) return;
            const result = { ...response, ...metadata, id: crypto.randomUUID() };
            let saved = true;
            try {
                const previous = this.readList(historyKey(entryId));
                this.storage.setItem(historyKey(entryId), JSON.stringify([result, ...(this.unsaved.get(entryId) || []), ...previous]));
                this.unsaved.delete(entryId);
            } catch {
                saved = false;
                this.unsaved.set(entryId, [result, ...(this.unsaved.get(entryId) || [])]);
            }
            if (this.entryId === entryId) {
                this.loadHistory(result.id);
                this.setStatus(saved ? 'Результат сохранён в истории.' : 'История не сохранилась. Скопируйте результат перед выходом.');
            }
        } catch (error) {
            if (this.entryId === entryId) this.setStatus(error.message);
        } finally {
            this.pending.delete(entryId);
            this.discarded.delete(entryId);
            if (this.entryId === entryId) {
                remote.checked = false;
                this.updateRunButton();
            }
        }
    }

    loadHistory(selected) {
        const unsaved = this.unsaved.get(this.entryId) || [];
        try {
            this.results = [...unsaved, ...this.readList(historyKey(this.entryId))];
        } catch {
            this.results = unsaved;
            this.setStatus('Не удалось прочитать историю запусков.');
        }
        this.renderHistory(selected || '', true);
    }

    renderHistory(selected = this.nodes.result.value, reset = false) {
        const { history, result, compare } = this.nodes;
        history.hidden = this.results.length === 0;
        if (history.hidden) return;
        const choices = this.results.map(run => [run.id,
            [formatDate(run.date), run.templateName, providerNames[run.provider], run.resolvedModel || run.model].filter(Boolean).join(' · ')]);
        const previous = reset ? '' : compare.value;
        setOptions(result, choices, selected);
        const alternatives = choices.filter(([id]) => id !== result.value);
        setOptions(compare, [['', 'Без сравнения'], ...alternatives], previous);
        compare.disabled = !alternatives.length;
        this.renderOutputs();
    }

    renderOutputs() {
        const { result, compare, outputs } = this.nodes;
        const selected = [this.results.find(item => item.id === result.value), this.results.find(item => item.id === compare.value)].filter(Boolean);
        outputs.classList.toggle('studio-fields', selected.length > 1);
        outputs.replaceChildren(...selected.map(run => {
            const article = document.createElement('article');
            const title = document.createElement('h4');
            const model = run.resolvedModel && run.resolvedModel !== run.model ? run.model + ' → ' + run.resolvedModel : run.model;
            title.textContent = run.templateName + ' · ' + providerNames[run.provider] + ' ' + model;
            const meta = document.createElement('p');
            meta.textContent = [formatDate(run.date), run.versionName + (run.sourceDigest ? ' · ' + run.sourceDigest.slice(0, 8) : ''),
                'Редакция шаблона ' + run.revision + (run.edited ? ' · изменённый промпт' : '')].filter(Boolean).join(' · ');
            const copy = document.createElement('button');
            copy.type = 'button';
            copy.textContent = 'Копировать результат';
            copy.addEventListener('click', async () => {
                try {
                    await navigator.clipboard.writeText(run.text);
                    this.setStatus('Результат скопирован.');
                } catch {
                    this.setStatus('Не удалось скопировать результат.');
                }
            });
            const output = document.createElement('pre');
            output.textContent = run.text;
            const details = document.createElement('details');
            const summary = document.createElement('summary');
            summary.textContent = 'Промпт запуска';
            const prompt = document.createElement('pre');
            prompt.textContent = run.prompt;
            details.append(summary, prompt);
            article.append(title, meta, copy, output, details);
            return article;
        }));
    }
}
