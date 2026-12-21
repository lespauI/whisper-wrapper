const { JSDOM } = require('jsdom');
const { StudioProfiles } = require('../../../src/renderer/controllers/StudioProfiles.js');
const { FileUploadController } = require('../../../src/renderer/controllers/FileUploadController.js');
const { RecordingController } = require('../../../src/renderer/controllers/RecordingController.js');

let dom;
let profiles;
let root;

function input(selector, value, eventType = 'input') {
    const field = root.querySelector(selector);
    field.value = value;
    field.dispatchEvent(new window.Event(eventType, { bubbles: true }));
}

function action(name) {
    root.querySelector(`[data-action="${name}"]`).click();
}

function choose(id) {
    input('#studio-profile-select', id, 'change');
}

beforeEach(() => {
    dom = new JSDOM('<div id="studio-profiles"></div>', { url: 'http://localhost' });
    global.window = dom.window;
    global.document = dom.window.document;
    window.electronAPI = { setConfig: jest.fn() };
    root = document.getElementById('studio-profiles');
    profiles = new StudioProfiles(root);
});

afterEach(() => {
    dom.window.close();
    delete global.window;
    delete global.document;
});

test('creates, saves, duplicates and reloads profiles without changing app settings', () => {
    action('create');
    input('#studio-profile-name', 'Редакция');
    input('[name="model"]', 'large');
    input('[name="language"]', 'ru');
    input('[name="initialPrompt"]', 'Имена и термины');
    action('save');
    const original = root.querySelector('#studio-profile-select').value;
    expect(profiles.getOptions()).toEqual({ model: 'large', language: 'ru', initialPrompt: 'Имена и термины', useInitialPrompt: true });

    action('duplicate');
    expect(root.querySelector('#studio-profile-name').value).toBe('Редакция — копия');
    input('[name="threads"]', '6');
    input('[name="useGpu"]', 'false');
    input('[name="useInitialPrompt"]', 'false');
    action('save');
    const copy = root.querySelector('#studio-profile-select').value;
    expect(copy).not.toBe(original);

    profiles = new StudioProfiles(root);
    choose(copy);
    expect(profiles.getOptions()).toMatchObject({ model: 'large', threads: 6, useGpu: false, useInitialPrompt: false });
    choose(original);
    expect(profiles.getOptions()).toEqual({ model: 'large', language: 'ru', initialPrompt: 'Имена и термины', useInitialPrompt: true });
    expect(window.electronAPI.setConfig).not.toHaveBeenCalled();
});

test('keeps processing and VAD overrides scoped to their source and restores the selected preset', () => {
    profiles.setContext('record');
    choose('meeting');
    input('[name="captureMode"]', 'system');
    input('[name="vadEngine"]', 'webrtc');
    input('[name="vadEnabled"]', 'false');
    const recordingOptions = profiles.getOptions('record');
    expect(recordingOptions).toEqual({ translate: false });
    expect(profiles.getCaptureOptions()).toEqual({ captureMode: 'system', ongoingEnabled: true, vad: { engine: 'webrtc', mode: 'balanced', enabled: false } });

    profiles.setContext('upload:first');
    input('[name="language"]', 'ru');
    input('[name="flashAttn"]', 'false');
    profiles.setContext('upload:second');
    expect(profiles.getOptions()).toEqual({});
    profiles.setContext('history:existing');
    choose('fast');
    expect(profiles.getOptions()).toEqual({ model: 'tiny' });
    expect(profiles.getOptions('upload:first')).toEqual({ language: 'ru', flashAttn: false });

    profiles.setContext('record');
    expect(root.querySelector('[name="captureMode"]').value).toBe('system');
    action('restore');
    expect(profiles.getCaptureOptions()).toEqual({ captureMode: 'both', ongoingEnabled: true, vad: { mode: 'balanced', enabled: true } });
});

test('sanitizes stored profile options before redisplaying them', () => {
    window.localStorage.setItem('whisper-studio-profiles-v1', JSON.stringify([{
        id: 'custom-broken', name: 'Проба',
        options: { model: '../invalid', language: 'auto', threads: 99, gpuDevice: 0, unexpected: true, initialPrompt: 'nul\u0000' }
    }]));
    profiles = new StudioProfiles(root);
    choose('custom-broken');
    expect(profiles.getOptions()).toEqual({ language: 'auto', gpuDevice: 0 });
});

test('sends the queued upload profile through IPC while preserving the open editor', async () => {
    window.studio = { enqueueFile: jest.fn(), completed: jest.fn() };
    window.electronAPI.transcribeFile = jest.fn().mockResolvedValue({ success: true, historyId: 'upload-entry' });
    window.electronAPI.onTranscriptionProgress = jest.fn().mockReturnValue(jest.fn());
    const controller = Object.create(FileUploadController.prototype);
    controller.appState = { getFileUploadState: () => ({}), setFileUploadState: jest.fn(), setTranscriptionState: jest.fn() };
    controller.statusController = { beginTranscription: () => ({}), updateStatus: jest.fn(), showProgress: jest.fn(), endTranscription: jest.fn() };
    controller.showTranscriptionResult = jest.fn();
    await controller.handleFileUpload('/audio.wav');
    expect(window.studio.enqueueFile).toHaveBeenCalledWith('/audio.wav');
    expect(window.electronAPI.transcribeFile).not.toHaveBeenCalled();

    profiles.setContext('upload:audio');
    choose('fast');
    await expect(controller.processFile('/audio.wav', profiles.getOptions())).resolves.toMatchObject({ success: true, historyId: 'upload-entry' });
    expect(window.electronAPI.transcribeFile).toHaveBeenCalledWith('/audio.wav', { processingOptions: { model: 'tiny' } });
    expect(window.studio.completed).toHaveBeenCalledWith('upload-entry', 'upload', { proofread: undefined });
    expect(controller.appState.setTranscriptionState).not.toHaveBeenCalled();
    expect(controller.showTranscriptionResult).not.toHaveBeenCalled();
});

test('uses the recording source options even while inspecting history', async () => {
    window.studio = { completed: jest.fn() };
    window.studioProfiles = profiles;
    window.electronAPI.transcribeAudio = jest.fn().mockResolvedValue({ success: true, historyId: 'record-entry' });
    window.electronAPI.onTranscriptionProgress = jest.fn().mockReturnValue(jest.fn());
    const controller = Object.create(RecordingController.prototype);
    const buffer = new ArrayBuffer(16);
    const proofread = { model: 'gpt-6-luna', effort: 'xhigh', allowRemote: true };
    controller.summaryRequested = true;
    controller.proofreadRequested = proofread;
    controller.recordingBlob = { arrayBuffer: async () => {
        controller.summaryRequested = false;
        controller.proofreadRequested = undefined;
        return buffer;
    } };
    controller.appState = { setTranscriptionState: jest.fn() };
    controller.statusController = { beginTranscription: () => ({}), updateStatus: jest.fn(), endTranscription: jest.fn() };
    profiles.setContext('record');
    input('[name="language"]', 'ru');
    profiles.setContext('history:existing');
    input('[name="language"]', 'auto');
    await controller.transcribeRecording();
    expect(window.electronAPI.transcribeAudio).toHaveBeenCalledWith(buffer, null, { processingOptions: { language: 'ru' } });
    expect(window.studio.completed).toHaveBeenCalledWith('record-entry', 'record', { summaryRequested: true, proofread });
    expect(controller.appState.setTranscriptionState).not.toHaveBeenCalled();
});

test('reads mic and system levels independently while retaining the mixed level for chunking', () => {
    document.body.insertAdjacentHTML('beforeend', '<span id="audio-level-text"></span><span id="system-level"></span>');
    const controller = Object.create(RecordingController.prototype);
    Object.assign(controller, {
        analyser: { getByteFrequencyData: samples => samples.fill(128) },
        micAnalyser: { getByteFrequencyData: samples => samples.fill(51) },
        systemAnalyser: { getByteFrequencyData: samples => samples.fill(204) },
        dataArray: new Uint8Array(2), micSamples: new Uint8Array(2), systemSamples: new Uint8Array(2),
        micLevel: 0, systemLevel: 0, checkSmartChunkStop: jest.fn()
    });
    controller.updateAudioLevel();
    expect(controller.micLevel).toBe(20);
    expect(controller.systemLevel).toBe(80);
    expect(controller.currentAudioLevel).toBe(50);
    expect(document.getElementById('audio-level-text').textContent).toBe('20%');
    expect(document.getElementById('system-level').textContent).toBe('80%');
});

test('opens the nested browse button once and queues each selected drop', async () => {
    document.body.insertAdjacentHTML('beforeend', '<div id="file-upload"><button id="browse-btn">Browse</button></div>');
    const controller = Object.create(FileUploadController.prototype);
    controller.appState = { setUIState: jest.fn() };
    controller.statusController = { showError: jest.fn() };
    window.studio = { enqueueFile: jest.fn() };
    window.electronAPI.selectFile = jest.fn().mockResolvedValue({ canceled: true });
    window.electronAPI.authorizeDroppedFile = jest.fn(async file => `/imports/${file.name}`);
    controller.setupFileUpload();

    document.getElementById('browse-btn').click();
    expect(window.electronAPI.selectFile).toHaveBeenCalledTimes(1);
    const drop = new window.Event('drop', { bubbles: true, cancelable: true });
    drop.dataTransfer = { files: [{ name: 'first.wav' }, { name: 'second.mp4' }] };
    document.getElementById('file-upload').dispatchEvent(drop);
    await new Promise(resolve => setImmediate(resolve));
    expect(window.studio.enqueueFile.mock.calls).toEqual([['/imports/first.wav'], ['/imports/second.mp4']]);
    expect(controller.statusController.showError).not.toHaveBeenCalled();
});

test('snapshots the recording profile and honors an explicit Yab capture override', async () => {
    window.studioProfiles = profiles;
    profiles.setContext('record');
    input('[name="captureMode"]', 'microphone');
    input('[name="ongoingEnabled"]', 'true');
    input('[name="vadEngine"]', 'webrtc');
    input('[name="language"]', 'ru');
    profiles.setContext('history:existing');
    document.body.insertAdjacentHTML('beforeend', '<input id="ongoing-transcription" type="checkbox"><div id="ongoing-transcription-container" class="hidden"></div>');

    const mic = { getAudioTracks: () => [] };
    const system = { getAudioTracks: () => [] };
    window.AudioContext = jest.fn().mockReturnValue({
        createAnalyser: () => ({ frequencyBinCount: 128 }),
        createMediaStreamSource: () => ({ connect: jest.fn() })
    });
    const originalRecorder = global.MediaRecorder;
    const originalNavigator = Object.getOwnPropertyDescriptor(global, 'navigator');
    global.MediaRecorder = jest.fn().mockReturnValue({ start: jest.fn() });
    Object.defineProperty(global, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: jest.fn(async () => mic) } } });
    try {
        const controller = Object.create(RecordingController.prototype);
        Object.assign(controller, {
            captureMode: 'microphone',
            ongoingTranscription: { enabled: false },
            appState: { setRecordingState: jest.fn() },
            statusController: { updateStatus: jest.fn(), showError: jest.fn() },
            _getSystemAudioStream: jest.fn(async () => system),
            _getMixedStream: jest.fn(async () => ({})),
            getRecordingConstraints: jest.fn(),
            getMimeType: () => 'audio/webm',
            initializeAutoSaveSession: jest.fn(),
            initializeOngoingTranscription: jest.fn(),
            startRecordingTimer: jest.fn(),
            startVisualization: jest.fn(),
            startAutoSaveTimer: jest.fn(),
            updateRecordingUI: jest.fn()
        });
        await controller.startRecording('both');
        expect(controller._getMixedStream).toHaveBeenCalledWith(mic, system);
        expect(controller.activeCaptureMode).toBe('both');
        expect(controller.recordingCaptureOptions.vad).toEqual({ engine: 'webrtc' });
        expect(controller.recordingProcessingOptions).toEqual({ language: 'ru' });
        expect(controller.ongoingTranscription.enabled).toBe(true);
        expect(window.electronAPI.setConfig).not.toHaveBeenCalled();
    } finally {
        if (originalNavigator) Object.defineProperty(global, 'navigator', originalNavigator);
        else delete global.navigator;
        if (originalRecorder) global.MediaRecorder = originalRecorder;
        else delete global.MediaRecorder;
    }
});

test('edits a built-in profile without duplicating it and restores its factory settings only on confirmation', () => {
    profiles.setContext('record');
    choose('meeting');
    input('#studio-profile-name', 'Команда');
    input('[name="captureMode"]', 'microphone');
    input('[name="language"]', 'ru');
    action('save');
    profiles = new StudioProfiles(root);
    profiles.setContext('record');
    choose('meeting');
    expect(root.querySelector('#studio-profile-name').value).toBe('Команда');
    expect(root.querySelectorAll('option[value="meeting"]')).toHaveLength(1);
    expect(profiles.getCaptureOptions().captureMode).toBe('microphone');
    expect(profiles.getOptions().language).toBe('ru');
    input('[name="language"]', 'fr');
    action('restore');
    expect(profiles.getOptions().language).toBe('ru');
    window.confirm = jest.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    action('factory');
    expect(profiles.getOptions().language).toBe('ru');
    action('factory');
    expect(profiles.getCaptureOptions().captureMode).toBe('both');
    expect(root.querySelector('[data-action="factory"]').hidden).toBe(true);
    profiles = new StudioProfiles(root);
    choose('meeting');
    expect(profiles.getOptions()).toEqual({ translate: false });
    expect(root.querySelector('#studio-profile-name').value).toBe('Встреча');
    expect(window.electronAPI.setConfig).not.toHaveBeenCalled();
});

test('selects separate startup profiles for import, recording and reprocessing, including new profiles', () => {
    action('create');
    input('#studio-profile-name', 'Интервью');
    input('[name="language"]', 'ru');
    root.querySelector('#studio-profile-default').click();
    action('save');
    const custom = profiles.getDraft().profileId;
    profiles.setContext('record');
    choose('meeting');
    root.querySelector('#studio-profile-default').click();
    action('save');
    profiles.setContext('history:first');
    choose('video');
    root.querySelector('#studio-profile-default').click();
    action('save');

    profiles = new StudioProfiles(root);
    expect(profiles.getDraft().profileId).toBe(custom);
    expect(profiles.getOptions('upload:a.wav').language).toBe('ru');
    expect(profiles.getCaptureOptions().captureMode).toBe('both');
    expect(profiles.getDraft('history:second').profileId).toBe('video');
    choose('fast');
    root.querySelector('#studio-profile-default').click();
    action('save');
    profiles = new StudioProfiles(root);
    expect(profiles.getOptions()).toEqual({ model: 'tiny' });
    expect(profiles.getDraft('record').profileId).toBe('meeting');
    root.querySelector('#studio-profile-default').click();
    action('save');
    profiles = new StudioProfiles(root);
    expect(profiles.getDraft().profileId).toBe('default');
});

test('persists changes to the standard profile but preserves local changes for other sources', () => {
    profiles.setContext('record');
    input('[name="language"]', 'fr');
    profiles.setContext('upload');
    input('[name="language"]', 'ru');
    action('save');
    expect(profiles.getOptions('record')).toEqual({ language: 'fr' });
    profiles = new StudioProfiles(root);
    expect(profiles.getOptions()).toEqual({ language: 'ru' });
    expect(window.electronAPI.setConfig).not.toHaveBeenCalled();
});

test('protects stored profiles against malformed storage and duplicate names', () => {
    action('create');
    input('#studio-profile-name', 'Видео');
    action('save');
    expect(profiles.status.textContent).toContain('имя уже есть');
    expect(profiles.saved.size).toBe(0);
    const key = 'whisper-studio-profiles-v1';
    window.localStorage.setItem(key, 'invalid');
    profiles = new StudioProfiles(root);
    input('[name="language"]', 'ru');
    action('save');
    expect(profiles.status.textContent).toContain('Не удалось прочитать');
    expect(window.localStorage.getItem(key)).toBe('invalid');
});

test('offers installed GigaAM per task and restores Whisper controls on switching back', () => {
    const model = root.querySelector('[name="model"]');
    const language = root.querySelector('[name="language"]').closest('label');
    expect(model.querySelector('[value="gigaam-v4"]').disabled).toBe(true);
    profiles.setDefaults({ model: 'base', gigaamInstalled: true });
    profiles.installedModels([{ name: 'base' }]);
    expect(model.querySelector('[value="gigaam-v4"]').disabled).toBe(false);
    input('[name="model"]', 'gigaam-v4');
    expect(profiles.getOptions()).toEqual({ model: 'gigaam-v4' });
    expect(language.hidden).toBe(true);
    expect(root.querySelector('#studio-profile-performance').hidden).toBe(true);
    profiles.setContext('record');
    expect(language.hidden).toBe(false);
    profiles.setDefaults({ model: 'gigaam-v4' });
    expect(language.hidden).toBe(true);
    expect(root.querySelector('#studio-profile-capture').hidden).toBe(false);
    input('[name="model"]', 'base');
    expect(language.hidden).toBe(false);
    expect(window.electronAPI.setConfig).not.toHaveBeenCalled();
});
