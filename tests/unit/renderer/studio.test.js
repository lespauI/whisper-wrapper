const { JSDOM } = require('jsdom');
const { TranscriptionController } = require('../../../src/renderer/controllers/TranscriptionController.js');
const { Studio } = require('../../../src/renderer/controllers/Studio.js');
const { summaryParts, displayTitle, materialKind } = require('../../../src/renderer/controllers/StudioLibrary.js');
const { versionDescription } = require('../../../src/renderer/controllers/StudioVersions.js');
const { StudioQueue } = require('../../../src/renderer/controllers/StudioQueue.js');
const { RecordingController } = require('../../../src/renderer/controllers/RecordingController.js');

let dom;
let studio;

beforeEach(() => {
    dom = new JSDOM('<input id="studio-auto" type="checkbox" checked><div id="studio-versions"></div>', { url: 'http://localhost' });
    global.window = dom.window;
    global.document = window.document;
    global.localStorage = window.localStorage;
    window.electronAPI = { studio: { ready: jest.fn() } };
    studio = Object.assign(Object.create(Studio.prototype), {
        tab: 'library', library: { search: jest.fn(), entries: [] }, status: { updateStatus: jest.fn() },
        autoSummary: jest.fn(), open: jest.fn(), busy: () => false
    });
});

afterEach(() => {
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.localStorage;
});

test.each([
    ['record', true, true, 10, false, 1, 0],
    ['record', false, true, 10, false, 0, 1],
    ['record', true, false, 10, false, 0, 1],
    ['record', true, true, 0, false, 0, 0],
    ['record', true, true, 10, true, 0, 0],
    ['upload', true, true, 10, false, 0, 1]
])('completion for %s with initial consent %s, final consent %s, %i words and partial %s', async (source, initial, final, wordCount, partial, summaries, notifications) => {
    studio.library.entries.push({ id: 'm', wordCount, partial });
    document.getElementById('studio-auto').checked = final;
    await studio.afterSave('m', source, { summaryRequested: initial });
    expect(studio.autoSummary).toHaveBeenCalledTimes(summaries);
    expect(window.electronAPI.studio.ready).toHaveBeenCalledTimes(notifications);
    expect(studio.open).not.toHaveBeenCalled();
});

test.each([[undefined, true, 1], [undefined, false, 0], [false, true, 0]])('respects recording setting %s over nested setting %s', async (direct, nested, calls) => {
    const controller = Object.assign(Object.create(RecordingController.prototype), {
        combineRecordingChunks: async blob => blob, showRecordingInfo: jest.fn(), updateRecordingUI: jest.fn(),
        appState: { setRecordingState: jest.fn(), getRecordingState: () => ({ autoTranscribe: direct, settings: { autoTranscribe: nested } }) },
        statusController: studio.status, transcribeRecording: jest.fn()
    });
    await controller.handleRecordingComplete('blob');
    expect(controller.transcribeRecording).toHaveBeenCalledTimes(calls);
});

test('queue serializes jobs, keeps failed rows and stops after cancellation', async () => {
    const paths = ['a', 'b', 'c', 'd'];
    const processFile = jest.fn().mockRejectedValueOnce(new Error('unreadable'))
        .mockResolvedValueOnce({ success: true, historyId: 'b' }).mockResolvedValueOnce({ canceled: true });
    const options = { model: 'tiny' };
    studio.profiles = { getOptions: () => options };
    const queue = Object.assign(Object.create(StudioQueue.prototype), {
        studio, items: paths.map(path => ({ path })), render: jest.fn(), uploader: { processFile }
    });
    queue.items[0].profileKey = 'upload:a';
    studio.profiles.getOptions = key => key === 'upload:a' ? { language: 'ru' } : options;
    const running = queue.submit();
    await queue.submit();
    await running;
    expect(processFile.mock.calls).toEqual([['a', { language: 'ru' }, undefined], ['b', options, undefined], ['c', options, undefined]]);
    expect(queue.items.map(item => item.state)).toEqual(['Ошибка. unreadable', 'Остановлено', '']);
    expect(queue.items.map(item => item.path)).toEqual(['a', 'c', 'd']);
    expect(queue.running).toBe(false);
});

test('a citation reveals the exact previous transcript without changing the primary', async () => {
    studio.material = { entry: { id: 'm' } };
    studio.primary = { id: 'revised' };
    const details = document.createElement('details');
    details.dataset.version = 'original';
    details.scrollIntoView = jest.fn();
    document.getElementById('studio-versions').append(details);
    studio.view = jest.fn();
    await studio.openCitation('m', 'original');
    expect(studio.view).toHaveBeenCalledWith('versions');
    expect(details.open).toBe(true);
    expect(studio.primary.id).toBe('revised');
});

test('version details show processing parameters', () => {
    expect(versionDescription({ settings: { model: 'tiny', useGpu: false } })).toBe('tiny · CPU');
});

test('manual titles take precedence over file names and fallback labels', () => {
    const entry = { title: 'Transcription 1', sourceFile: 'Lecture.mp4' };
    expect(displayTitle(entry)).toBe('Lecture.mp4');
    expect(materialKind(entry)).toBe('Видео');
    expect(displayTitle({ ...entry, titleEdited: true })).toBe(entry.title);
});

test('tasks stay separate from agreements and persist for this material only', () => {
    const entry = { id: 'm', summary: 'Решили\n• Выпустить\nСледующие шаги\n• Проверить' };
    expect(summaryParts(entry.summary)).toEqual({ text: 'Решили\n• Выпустить', tasks: ['Проверить'] });
    const first = item => studio.actions(item)[0].querySelector('input');
    const check = first(entry);
    document.body.append(check);
    check.click();
    expect(first(entry).checked).toBe(true);
    expect(first({ ...entry, id: 'other' }).checked).toBe(false);
    expect(summaryParts('Action items:\n- Prepare release').tasks).toEqual(['Prepare release']);
});

test('restoring an edit reveals the textarea and preserves its base version', () => {
    document.body.innerHTML = '<textarea class="hidden" id="transcription-text"></textarea><div id="transcription-segments"></div><button id="toggle-view-btn"></button>';
    const studioEdit = { id: 'm', base: 'version' };
    localStorage.setItem('whisper-transcription-draft', JSON.stringify({ text: 'edited', originalText: 'original', studioEdit, timestamp: Date.now() }));
    const controller = Object.assign(Object.create(TranscriptionController.prototype), {
        transcriptionState: {}, statusController: studio.status, updateTranscriptionStatus: jest.fn(), updateUndoRedoButtons: jest.fn()
    });
    controller.loadTranscriptionDraft();
    expect(controller.restoredEdit).toEqual(studioEdit);
    expect(document.querySelector('textarea').classList.contains('hidden')).toBe(false);
    expect(document.querySelector('textarea').value).toBe('edited');
    expect(document.querySelector('button').hidden).toBe(true);
    expect(controller.transcriptionState.history).toEqual(['original', 'edited']);
});

test('successful imports disappear from both the queue and the sidebar, partial results remain accessible', async () => {
    document.body.innerHTML = '<div id="studio-queue-link"></div><div id="studio-imports"></div><button id="studio-submit"></button><div id="studio-files"></div>';
    studio.profiles = { getOptions: () => ({}), drafts: new Map([['upload:a', {}]]) };
    const processFile = jest.fn().mockResolvedValueOnce({ success: true, historyId: 'one' })
        .mockResolvedValueOnce({ success: true, historyId: 'two' })
        .mockResolvedValueOnce({ success: true, historyId: 'three', partial: true });
    const queue = Object.assign(Object.create(StudioQueue.prototype), {
        studio, items: [{ path: 'a', profileKey: 'upload:a' }, { path: 'b' }], syncTarget: jest.fn(), uploader: { processFile }
    });
    queue.render();
    expect(document.querySelector('#studio-files input')).toBeNull();
    expect(document.getElementById('studio-files').textContent).not.toContain('Проба');
    await queue.submit();
    expect(processFile).toHaveBeenCalledTimes(2);
    expect(studio.profiles.drafts.size).toBe(0);
    expect(queue.items).toEqual([]);
    expect(document.getElementById('studio-queue-link').hidden).toBe(true);
    expect(document.getElementById('studio-imports').hidden).toBe(true);
    expect(document.getElementById('studio-files').children).toHaveLength(0);
    queue.items.push({ path: 'c', name: 'c.wav' });
    await queue.submit();
    expect(queue.items[0].id).toBe('three');
    expect(document.getElementById('studio-queue-link').hidden).toBe(false);
    document.querySelector('#studio-files button').click();
    expect(studio.open).toHaveBeenCalledWith('three');
});

function setupMaterial() {
    document.body.innerHTML = '<div id="library-tab"><div id="studio-source"></div><div id="studio-partial"></div>' +
        '<button data-view="versions"></button></div><div id="studio-tasks"></div>' +
        '<div id="studio-questions"></div><button id="studio-save-edit" hidden></button><audio id="studio-audio" hidden></audio>' +
        '<textarea id="transcription-text"></textarea><div id="transcription-segments"></div>';
    const controller = Object.assign(Object.create(TranscriptionController.prototype), {
        transcriptionState: {}, statusController: studio.status, updateTranscriptionStatus: jest.fn(),
        updateUndoRedoButtons: jest.fn(), hideAudioPlayer: jest.fn(), tabController: { switchTab: jest.fn() }
    });
    Object.assign(studio, {
        app: { controllers: { transcription: controller }, state: { setTranscriptionState: jest.fn() } },
        proofreading: { showStatus: jest.fn() }, ai: { setEntry: jest.fn() }, players: [],
        notes: jest.fn(), summary: jest.fn(), transcript: jest.fn(), context: jest.fn(), syncCapture: jest.fn()
    });
    Object.assign(studio.library, {
        currentEntryId: 'one', detailTitle: document.createElement('h4'), resultsEl: document.createElement('div')
    });
    return {
        entry: { id: 'one', title: 'Test', primaryVersionId: 'v2', summary: 'Long summary' }, text: 'Selected text',
        versions: [{ id: 'original', text: 'Original' }, { id: 'v2', text: 'Selected text' }]
    };
}

test('refreshing the open summary preserves reading position while switching materials resets it', () => {
    const material = setupMaterial();
    const viewport = document.getElementById('library-tab');
    studio.detail(material);
    viewport.scrollTop = 850;
    studio.detail(material);
    expect(viewport.scrollTop).toBe(850);
    studio.detail({ ...material, entry: { ...material.entry, id: 'two' } });
    expect(viewport.scrollTop).toBe(0);
    viewport.scrollTop = 340;
    studio.view('text');
    expect(viewport.scrollTop).toBe(0);
});

test('editor tab loads the selected primary version, preserves edits and asks before replacing a draft', () => {
    const material = setupMaterial();
    const controller = studio.app.controllers.transcription;
    const field = document.getElementById('transcription-text');
    studio.detail(material);
    studio.changedTab('transcription');
    expect(field.value).toBe('Selected text');
    expect(studio.editing).toEqual({ id: 'one', base: 'v2' });
    expect(document.getElementById('studio-save-edit').hidden).toBe(false);
    expect(controller.tabController.switchTab).not.toHaveBeenCalled();
    field.value = 'Draft';
    controller.transcriptionState.isDirty = true;
    window.confirm = jest.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    studio.changedTab('library');
    studio.changedTab('transcription');
    expect(window.confirm).not.toHaveBeenCalled();
    expect(field.value).toBe('Draft');
    studio.changedTab('library');
    studio.library.currentEntryId = 'two';
    studio.changedTab('transcription');
    expect(window.confirm).not.toHaveBeenCalled();
    studio.detail({ entry: { id: 'two', title: 'Other' }, text: 'Other text' });
    expect(field.value).toBe('Draft');
    expect(studio.editing.id).toBe('one');
    studio.changedTab('library');
    studio.changedTab('transcription');
    expect(field.value).toBe('Other text');
    expect(studio.editing).toEqual({ id: 'two', base: 'original' });
    expect(window.confirm).toHaveBeenCalledTimes(2);
});
