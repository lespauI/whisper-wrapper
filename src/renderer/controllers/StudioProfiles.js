const STORAGE_KEY = 'whisper-studio-profiles-v1';
const NAME_LIMIT = 80;
const PROMPT_LIMIT = 1000;
const INHERIT = 'По умолчанию';
const MODELS = ['tiny', 'tiny.en', 'base', 'base.en', 'small', 'small.en', 'medium', 'medium.en', 'large', 'turbo'];
const LANGUAGES = {
    auto: 'Авто', en: 'Английский', es: 'Испанский', fr: 'Французский', de: 'Немецкий',
    it: 'Итальянский', pt: 'Португальский', ru: 'Русский', ja: 'Японский', ko: 'Корейский', zh: 'Китайский'
};
const TOGGLE = { true: 'Вкл.', false: 'Выкл.' };
const CAPTURE_MODES = { microphone: 'Микрофон', system: 'Система', both: 'Микрофон и система' };
const VAD_ENGINES = { energy: 'Energy', webrtc: 'WebRTC' };
const VAD_MODES = { conservative: 'Мягкий', balanced: 'Сбалансированный', aggressive: 'Строгий' };
const BUILT_INS = [
    { id: 'default', name: 'Стандартный', options: {} },
    { id: 'video', name: 'Видео', options: { language: 'auto', translate: false } },
    { id: 'meeting', name: 'Встреча', options: { captureMode: 'both', ongoingEnabled: true, vadEnabled: true, vadMode: 'balanced', translate: false } },
    { id: 'fast', name: 'Быстрый', options: { model: 'tiny' } }
];

const scopes = { upload: 'импорта', record: 'записи', history: 'повторной обработки' };
const builtIn = id => BUILT_INS.find(profile => profile.id === id);
const scopeOf = key => key.split(':')[0];

const select = (label, name, choices) => `
    <label>${label}<select name="${name}">
        <option value="">${INHERIT}</option>
        ${Object.entries(choices).map(([value, title]) => `<option value="${value}">${title}</option>`).join('')}
    </select></label>`;

const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const boolean = value => typeof value === 'boolean';
const captureFields = ['captureMode', 'ongoingEnabled', 'vadEnabled', 'vadEngine', 'vadMode'];
const validators = {
    model: value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,79}$/i.test(value),
    language: value => typeof value === 'string' && /^(auto|[a-z]{2,3})$/.test(value),
    initialPrompt: value => typeof value === 'string' && value.length <= PROMPT_LIMIT && !value.includes('\0'),
    useInitialPrompt: boolean,
    threads: value => integer(value, 1, 64),
    useGpu: boolean,
    flashAttn: boolean,
    gpuDevice: value => integer(value, 0, 16),
    translate: boolean,
    captureMode: value => Object.hasOwn(CAPTURE_MODES, value),
    ongoingEnabled: boolean,
    vadEnabled: boolean,
    vadEngine: value => Object.hasOwn(VAD_ENGINES, value),
    vadMode: value => Object.hasOwn(VAD_MODES, value)
};

function validatedOptions(options) {
    return Object.fromEntries(Object.entries(validators)
        .filter(([name, valid]) => valid(options?.[name]))
        .map(([name]) => [name, options[name]]));
}

function selectNumbers(min, max) {
    return Object.fromEntries(Array.from({ length: max - min + 1 }, (_, index) => {
        const value = min + index;
        return [value, value];
    }));
}

export class StudioProfiles {
    constructor(root = document.getElementById('studio-profiles')) {
        this.root = root;
        this.context = 'upload';
        this.drafts = new Map();
        this.saved = new Map();
        const toggle = document.getElementById('studio-toggle');
        if (toggle) {
            toggle.textContent = 'Профили';
            toggle.title = 'Профили и параметры обработки';
        }
        this.root.innerHTML = `
            <label>Профиль<select id="studio-profile-select"></select></label>
            <div class="studio-profile-actions studio-fields" style="margin-top: 8px">
                <button type="button" data-action="create">+ Создать</button>
                <button type="button" data-action="duplicate">Дублировать</button>
            </div>
            <label id="studio-profile-name-field">Имя профиля<input id="studio-profile-name" maxlength="${NAME_LIMIT}"></label>
            <label><input id="studio-profile-default" type="checkbox"> <span></span></label>
            <div class="studio-fields">
                ${select('Модель', 'model', Object.fromEntries(MODELS.map(model => [model, model])))}
                ${select('Язык', 'language', LANGUAGES)}
            </div>
            <label>Словарь Whisper<textarea name="initialPrompt" rows="2" spellcheck="false" maxlength="${PROMPT_LIMIT}" placeholder="Термины и имена"></textarea></label>
            <details id="studio-profile-performance">
                <summary>Производительность и язык</summary>
                <div class="studio-fields">
                    ${select('Ускорение', 'useGpu', { true: 'GPU', false: 'CPU' })}
                    ${select('Потоки', 'threads', selectNumbers(1, 64))}
                    ${select('Flash Attention', 'flashAttn', TOGGLE)}
                    ${select('Устройство GPU', 'gpuDevice', selectNumbers(0, 16))}
                    ${select('Словарь', 'useInitialPrompt', TOGGLE)}
                    ${select('Перевод на англ.', 'translate', TOGGLE)}
                </div>
            </details>
            <details id="studio-profile-capture" hidden>
                <summary>Запись и речь</summary>
                <div class="studio-fields">
                    ${select('Источник', 'captureMode', CAPTURE_MODES)}
                    ${select('Текст в реальном времени', 'ongoingEnabled', TOGGLE)}
                    ${select('Детектор речи (VAD)', 'vadEnabled', TOGGLE)}
                    ${select('Движок VAD', 'vadEngine', VAD_ENGINES)}
                    ${select('Чувствительность VAD', 'vadMode', VAD_MODES)}
                </div>
            </details>
            <div class="studio-row">
                <button type="button" class="studio-primary" data-action="save">Сохранить профиль</button>
                <button type="button" data-action="restore">Отменить</button>
            </div>
            <p id="studio-profile-status" class="studio-note" role="status"></p>
            <button type="button" data-action="factory" hidden>Вернуть исходный профиль</button>`;
        this.profileSelect = root.querySelector('#studio-profile-select');
        this.nameInput = root.querySelector('#studio-profile-name');
        this.defaultInput = root.querySelector('#studio-profile-default');
        this.saveButton = root.querySelector('[data-action="save"]');
        this.restoreButton = root.querySelector('[data-action="restore"]');
        this.factoryButton = root.querySelector('[data-action="factory"]');
        this.status = root.querySelector('#studio-profile-status');
        this.fields = Array.from(root.querySelectorAll('[name]'));
        this.profileSelect.addEventListener('change', () => this.applyProfile(this.profileSelect.value));
        this.nameInput.addEventListener('input', () => {
            this.getDraft().name = this.nameInput.value;
            this.changed();
        });
        this.defaultInput.addEventListener('change', () => {
            this.getDraft().isDefault = this.defaultInput.checked;
            this.changed();
        });
        this.fields.forEach(field => field.addEventListener('input', () => this.updateField(field)));
        root.querySelector('[data-action="create"]').addEventListener('click', () => this.startProfile(false));
        root.querySelector('[data-action="duplicate"]').addEventListener('click', () => this.startProfile(true));
        this.saveButton.addEventListener('click', () => this.saveProfile());
        this.restoreButton.addEventListener('click', () => this.restoreProfile());
        this.factoryButton.addEventListener('click', () => this.resetBuiltIn());
        this.loadProfiles();
        this.render();
    }

    loadProfiles() {
        try {
            const profiles = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '[]');
            if (!Array.isArray(profiles)) throw new Error('Invalid profile storage');
            for (const profile of profiles) {
                if ((!builtIn(profile?.id) && !/^custom-[a-z0-9-]+$/.test(profile?.id)) || typeof profile?.name !== 'string' || !profile.name.trim()) continue;
                const defaultFor = Object.keys(scopes).filter(scope => Array.isArray(profile.defaultFor) && profile.defaultFor.includes(scope));
                this.saved.set(profile.id, {
                    id: profile.id, name: profile.name.trim().slice(0, NAME_LIMIT), options: validatedOptions(profile.options), defaultFor
                });
            }
        } catch {
            this.loadError = 'Не удалось прочитать сохранённые профили';
        }
    }

    defaultId(key) {
        const scope = scopeOf(key);
        for (const profile of this.saved.values()) {
            if (profile.defaultFor.includes(scope)) return profile.id;
        }
        return 'default';
    }

    draftFor(id) {
        const profile = this.saved.get(id) || builtIn(id);
        return { profileId: id, name: profile.name, options: { ...profile.options } };
    }

    getDraft(key = this.context) {
        if (!this.drafts.has(key)) {
            if (key.startsWith('upload:')) {
                const base = this.getDraft('upload');
                this.drafts.set(key, { ...base, options: { ...base.options }, isDefault: undefined });
            } else {
                this.drafts.set(key, this.draftFor(this.defaultId(key)));
            }
        }
        return this.drafts.get(key);
    }

    setContext(key) {
        if (key === this.context) return;
        this.context = key;
        this.render();
    }

    getOptions(key) {
        const options = Object.fromEntries(Object.entries(this.getDraft(key).options)
            .filter(([name]) => !captureFields.includes(name)));
        if (options.initialPrompt && options.useInitialPrompt === undefined) options.useInitialPrompt = true;
        return options;
    }

    getCaptureOptions(key = 'record') {
        const { captureMode, ongoingEnabled, vadEnabled, vadEngine, vadMode } = this.getDraft(key).options;
        const vad = {};
        if (vadEnabled !== undefined) vad.enabled = vadEnabled;
        if (vadEngine !== undefined) vad.engine = vadEngine;
        if (vadMode !== undefined) vad.mode = vadMode;
        return { captureMode, ongoingEnabled, vad };
    }

    updateField(field) {
        const { name, value } = field;
        const options = this.getDraft().options;
        if (value === '') {
            delete options[name];
        } else {
            let parsed = value;
            if (name === 'threads' || name === 'gpuDevice') parsed = Number(value);
            if (name === 'initialPrompt') parsed = value.replaceAll('\0', '').trim().slice(0, PROMPT_LIMIT);
            if (validators[name] === boolean) parsed = value === 'true';
            if (validators[name](parsed)) options[name] = parsed;
        }
        if (name === 'model') this.updateModelControls();
        this.changed();
    }

    changed() {
        this.getDraft().dirty = true;
        this.saveButton.disabled = !!this.loadError;
        this.restoreButton.disabled = false;
        this.status.textContent = this.loadError || 'Изменения действуют для этого запуска. Сохраните их, чтобы обновить профиль.';
    }

    applyProfile(id) {
        if (!this.saved.has(id) && !builtIn(id)) return;
        this.drafts.set(this.context, this.draftFor(id));
        this.render();
        this.status.textContent = 'Профиль применён к этому источнику';
    }

    startProfile(duplicate) {
        const draft = this.getDraft();
        draft.restoreId = draft.restoreId ?? draft.profileId;
        draft.profileId = 'new';
        draft.isDefault = false;
        draft.dirty = true;
        draft.name = duplicate ? `${draft.name || 'Профиль'} — копия`.slice(0, NAME_LIMIT) : '';
        if (!duplicate) draft.options = {};
        this.render();
        this.nameInput.focus();
        this.nameInput.select();
        this.status.textContent = 'Укажите имя и сохраните профиль';
    }

    saveProfile() {
        const draft = this.getDraft();
        const name = draft.name.trim().slice(0, NAME_LIMIT);
        if (!name) {
            this.nameInput.focus();
            this.status.textContent = 'Введите имя профиля';
            return;
        }
        if (this.loadError) return;
        const conflicts = profile => profile.id !== draft.profileId && profile.name.toLowerCase() === name.toLowerCase();
        if (BUILT_INS.some(conflicts) || Array.from(this.saved.values()).some(conflicts)) {
            this.status.textContent = 'Такое имя уже есть. Укажите другое имя профиля.';
            this.nameInput.focus();
            return;
        }
        const id = draft.profileId === 'new' ? `custom-${Date.now()}-${Math.random().toString(36).slice(2)}` : draft.profileId;
        const scope = scopeOf(this.context);
        const saved = new Map(this.saved);
        const defaultFor = new Set(saved.get(id)?.defaultFor);
        if (!this.context.startsWith('upload:') && draft.isDefault !== undefined) {
            const previous = saved.get(this.defaultId(this.context));
            if (draft.isDefault && previous && previous.id !== id) {
                saved.set(previous.id, { ...previous, defaultFor: previous.defaultFor.filter(key => key !== scope) });
            }
            if (draft.isDefault && id !== 'default') defaultFor.add(scope);
            else defaultFor.delete(scope);
        }
        saved.set(id, { id, name, options: validatedOptions(draft.options), defaultFor: [...defaultFor] });
        this.persist(saved, id, 'Профиль сохранён');
    }

    resetBuiltIn() {
        const id = this.getDraft().profileId;
        if (!builtIn(id) || !this.saved.has(id)) return;
        if (!window.confirm('Вернуть исходное имя и параметры профиля? Ваши изменения этого профиля будут сброшены.')) return;
        const saved = new Map(this.saved);
        saved.set(id, { ...builtIn(id), defaultFor: saved.get(id).defaultFor });
        this.persist(saved, id, 'Исходный профиль восстановлен');
    }

    persist(saved, id, message) {
        try {
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...saved.values()]));
        } catch {
            this.status.textContent = 'Не удалось сохранить профиль';
            return;
        }
        this.saved = saved;
        for (const [key, draft] of this.drafts) {
            if (draft.profileId === id && !draft.dirty && !key.startsWith('upload:')) this.drafts.set(key, this.draftFor(id));
        }
        this.applyProfile(id);
        this.status.textContent = message;
    }

    restoreProfile() {
        const draft = this.getDraft();
        this.applyProfile(draft.restoreId ?? draft.profileId);
        this.status.textContent = 'Параметры профиля восстановлены';
    }

    installedModels(models) {
        if (!models?.length) return;
        this.installed = new Set(models.map(model => model.name));
        this.render();
    }

    updateModelControls() {
        const model = this.root.querySelector('[name="model"]');
        this.ensureOption(model, 'gigaam-v4');
        const option = model.querySelector('[value="gigaam-v4"]');
        option.disabled = !this.gigaamInstalled;
        option.textContent = this.gigaamInstalled ? 'GigaAM v4 (MLX)' : 'GigaAM v4 (MLX · не установлена)';
        const isGigaam = (model.value || this.defaultModel) === 'gigaam-v4';
        for (const field of ['language', 'initialPrompt']) {
            this.root.querySelector('[name="' + field + '"]').closest('label').hidden = isGigaam;
        }
        this.root.querySelector('#studio-profile-performance').hidden = isGigaam;
    }

    setDefaults({ model, language, gigaamInstalled }) {
        this.defaultModel = model;
        if (gigaamInstalled !== undefined) this.gigaamInstalled = gigaamInstalled;
        this.updateModelControls();
        const name = key => this.root.querySelector('[name="' + key + '"]').options[0];
        name('model').textContent = model ? model + ' · общ.' : INHERIT;
        if (language !== undefined) name('language').textContent = (LANGUAGES[language || 'auto'] || language) + ' · общ.';
    }

    render() {
        const draft = this.getDraft();
        const profiles = [...new Map([...BUILT_INS.map(profile => [profile.id, profile]), ...this.saved]).values()];
        if (draft.profileId === 'new') profiles.push({ id: 'new', name: 'Новый профиль' });
        this.profileSelect.replaceChildren(...profiles.map(({ id, name }) => new window.Option(name, id)));
        this.profileSelect.value = draft.profileId;
        this.nameInput.value = draft.name;
        const isDefault = this.defaultId(this.context) === draft.profileId;
        this.defaultInput.checked = draft.isDefault ?? isDefault;
        this.defaultInput.disabled = draft.profileId === 'default' && isDefault;
        this.defaultInput.nextElementSibling.textContent = 'По умолчанию для ' + scopes[scopeOf(this.context)];
        this.defaultInput.closest('label').hidden = this.context.startsWith('upload:');
        this.restoreButton.disabled = !draft.dirty;
        this.saveButton.disabled = !draft.dirty || !!this.loadError;
        const original = builtIn(draft.profileId);
        const saved = this.saved.get(draft.profileId);
        this.factoryButton.hidden = !original || !saved ||
            (original.name === saved.name && Object.keys(validators).every(key => original.options[key] === saved.options[key]));
        this.status.textContent = this.loadError || (draft.dirty ? 'Есть несохранённые изменения' : 'Параметры действуют для этого источника');
        this.root.querySelector('#studio-profile-capture').hidden = this.context !== 'record';
        const model = this.root.querySelector('[name="model"]');
        for (const option of document.querySelectorAll('#model-select option')) this.ensureOption(model, option.value);
        for (const field of this.fields) {
            const value = String(draft.options[field.name] ?? '');
            if (field.tagName === 'SELECT') this.ensureOption(field, value);
            field.value = value;
        }
        if (this.installed) {
            for (const name of this.installed) this.ensureOption(model, name);
            for (const option of model.options) {
                if (!option.value || option.value === 'gigaam-v4') continue;
                option.disabled = !this.installed.has(option.value);
                option.textContent = option.value + (option.disabled ? ' · загрузите в настройках' : '');
            }
        }
        this.updateModelControls();
    }

    ensureOption(selectField, value) {
        if (!Array.from(selectField.options).some(option => option.value === value)) {
            selectField.add(new window.Option(value, value));
        }
    }
}
