const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { StudioProofreading } = require('../../../src/renderer/controllers/StudioProofreading');
const { Studio, timedSegments } = require('../../../src/renderer/controllers/Studio');
const { versionDescription } = require('../../../src/renderer/controllers/StudioVersions');

const html = fs.readFileSync(path.join(__dirname, '../../../src/renderer/index.html'), 'utf8');
const defaults = { model: 'gpt-6-luna', effort: 'xhigh', allowRemote: true };
let dom, studio, calls, controls;

beforeEach(() => {
    dom = new JSDOM(html, { url: 'http://localhost' });
    global.window = dom.window;
    global.document = window.document;
    global.localStorage = window.localStorage;
    global.Option = window.Option;
    calls = {
        models: jest.fn().mockResolvedValue({ models: ['gpt-6.2-sol', defaults.model] }),
        proofread: jest.fn()
    };
    window.electronAPI = { calls, studio: { ready: jest.fn() } };
    const library = {
        entries: [{ id: 'one', wordCount: 12 }, { id: 'two', wordCount: 16 }],
        currentEntryId: 'one', search: jest.fn(), showDetail: jest.fn(), callJobs: new Map(), updateCallActions: jest.fn()
    };
    studio = Object.assign(Object.create(Studio.prototype), {
        library, tab: 'library', queue: { items: [] }, proofreadQueue: Promise.resolve(),
        proofreading: new StudioProofreading(library.callJobs), autoSummary: jest.fn(),
        status: { updateStatus: jest.fn(), showError: jest.fn() }
    });
    controls = studio.proofreading.controls;
    document.getElementById('studio-auto').checked = true;
});

afterEach(() => {
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.localStorage;
    delete global.Option;
});

test('each source requires opt-in and shares model preferences independently of summaries', async () => {
    const { upload, record } = controls;
    const settings = studio.proofreading;
    expect(settings.snapshot('upload')).toBeUndefined();
    upload.checkbox.click();
    await Promise.resolve();
    expect(settings.snapshot('record')).toBeUndefined();
    const snapshot = settings.snapshot('upload');
    expect(snapshot).toEqual(defaults);
    upload.model.value = 'gpt-6.2-sol';
    upload.model.onchange();
    upload.effort.value = 'medium';
    upload.effort.onchange();
    record.checkbox.click();
    expect(settings.snapshot('record')).toEqual({ model: 'gpt-6.2-sol', effort: 'medium', allowRemote: true });
    expect(snapshot).toEqual(defaults);
    expect(localStorage.getItem('studio.proofread.effort')).toBe('medium');
    expect(localStorage.getItem('studio.proofread.model')).toBe('gpt-6.2-sol');
    expect(localStorage.getItem('codex.summary-model')).toBeNull();
    expect(versionDescription({ kind: 'proofread', settings: { proofread: defaults } })).toContain('Extra High');
});

test('keeps Luna available and surfaces a model catalog failure', async () => {
    calls.models.mockRejectedValueOnce(new Error('offline'));
    controls.record.checkbox.click();
    await Promise.resolve();
    expect(controls.record.warning.textContent).toBe('offline');
    expect(studio.proofreading.snapshot('record')).toEqual(defaults);
});

test.each([[false, false, 1, false], [true, false, 1, true], [true, true, 0, false], [true, true, 1, true], [false, true, 1, false]])(
    'does not send without initial and final consent, a complete transcript and speech (%s, %s, %s, %s)',
    async (initial, final, wordCount, partial) => {
        Object.assign(studio.library.entries[0], { wordCount, partial });
        controls.upload.checkbox.checked = final;
        await studio.completed('one', 'upload', { proofread: initial ? defaults : undefined });
        await studio.proofreadQueue;
        expect(calls.proofread).not.toHaveBeenCalled();
    });

test('finishes proofreading before invoking summary and leaves other open materials alone', async () => {
    controls.record.checkbox.click();
    let finish;
    calls.proofread.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await studio.completed('one', 'record', { proofread: defaults, summaryRequested: true });
    expect(calls.proofread).toHaveBeenCalledWith('one', defaults);
    expect(studio.autoSummary).not.toHaveBeenCalled();
    expect(studio.library.callJobs.has('one')).toBe(true);
    studio.library.currentEntryId = 'two';
    finish();
    await studio.proofreadQueue;
    expect(studio.autoSummary).toHaveBeenCalledWith('one');
    expect(studio.library.callJobs.size).toBe(0);
    expect(studio.library.showDetail).not.toHaveBeenCalled();
});

test('queue runs one request at a time and respects a late opt-out', async () => {
    controls.upload.checkbox.click();
    let finish;
    calls.proofread.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    for (const id of ['one', 'two']) await studio.completed(id, 'upload', { proofread: defaults });
    expect(calls.proofread).toHaveBeenCalledTimes(1);
    controls.upload.checkbox.click();
    finish();
    await studio.proofreadQueue;
    expect(calls.proofread).toHaveBeenCalledTimes(1);
    expect(studio.library.showDetail).toHaveBeenCalledWith('one');
    expect(window.electronAPI.studio.ready).toHaveBeenCalledTimes(2);
    expect(studio.library.callJobs.size).toBe(0);
});

test('shows proofreading failures and still runs a requested summary on the original', async () => {
    controls.record.checkbox.click();
    calls.proofread.mockRejectedValueOnce(new Error('offline'));
    await studio.completed('one', 'record', { proofread: defaults, summaryRequested: true });
    await studio.proofreadQueue;
    studio.proofreading.showStatus('one');
    expect(document.getElementById('studio-message').textContent).toContain('offline');
    expect(studio.autoSummary).toHaveBeenCalledWith('one');
    expect(studio.library.callJobs.size).toBe(0);
});

function setupRerun(version) {
    studio.library.currentEntry = studio.library.entries[0];
    studio.busy = () => false;
    studio.context = jest.fn();
    studio.profiles = { getOptions: () => ({ model: 'tiny' }) };
    studio.status.beginTranscription = jest.fn().mockReturnValue({});
    studio.status.endTranscription = jest.fn();
    studio.api = { reprocess: jest.fn().mockResolvedValue({ success: true, version }) };
}

test('the full run sends only its saved version ID and the selected proofreading settings', async () => {
    setupRerun({ id: 'new-version', text: 'new text' });
    expect(document.querySelector('#studio-preview, #studio-offset')).toBeNull();
    controls.reprocess.checkbox.click();
    controls.reprocess.effort.value = 'medium';
    controls.reprocess.effort.onchange();
    const run = studio.reprocess();
    controls.reprocess.effort.value = 'low';
    controls.reprocess.effort.onchange();
    studio.library.currentEntryId = 'two';
    await run;
    await studio.proofreadQueue;
    expect(studio.api.reprocess).toHaveBeenCalledWith('one', { settings: { model: 'tiny' } });
    expect(calls.proofread).toHaveBeenCalledWith('one', { ...defaults, effort: 'medium', versionId: 'new-version' });
    expect(studio.library.showDetail).not.toHaveBeenCalled();
    expect(studio.library.callJobs.size).toBe(0);
});

test.each([
    [false, true, { id: 'new', text: 'hello' }],
    [true, false, { id: 'new', text: 'hello' }],
    [true, true, { id: 'new', text: 'hello', partial: true }],
    [true, true, { id: 'new', text: '  ' }],
    [true, true, { text: 'no version ID' }]
])('skips rerun proofreading without consent or a complete saved transcript (%s, %s, %j)', async (before, after, version) => {
    setupRerun(version);
    controls.upload.checkbox.click();
    controls.reprocess.checkbox.checked = before;
    const run = studio.reprocess();
    controls.reprocess.checkbox.checked = after;
    await run;
    await studio.proofreadQueue;
    expect(calls.proofread).not.toHaveBeenCalled();
    expect(studio.library.callJobs.size).toBe(0);
});

test('finishes proofreading without requesting manual review of preserved passages', async () => {
    controls.record.checkbox.click();
    calls.proofread.mockResolvedValueOnce({ versionId: 'v2', unverifiedCount: 2 });
    await studio.completed('one', 'record', { proofread: defaults, summaryRequested: true });
    await studio.proofreadQueue;
    expect(studio.status.updateStatus).toHaveBeenCalledWith('Вычитка готова. Исходник сохранён в «Версиях»');
    expect(studio.autoSummary).toHaveBeenCalledWith('one');
    expect(studio.library.showDetail).toHaveBeenCalledWith('one');
});

test.each([
    ['proofread', 'proofread', 'Вычитка Codex · gpt-6-luna · Extra High'],
    ['reviewed', 'audioReview', 'Сверка с аудио · отдельные фрагменты']
])('shows %s text with existing uncertainty markers as plain text', (kind, key, label) => {
    const text = '👋 [неразборчиво] <b>10</b>';
    const unverified = [{ start: 3, end: 17, reason: 'Уточнить имя' }];
    studio.primary = { kind, text, settings: { [key]: { ...defaults, unverified } } };
    studio.material = { canReprocess: false };
    const field = document.getElementById('library-detail-text');
    studio.library.detailText = field;
    field.textContent = text;
    document.getElementById('studio-audio').pause = jest.fn();
    studio.transcript({});
    expect(versionDescription(studio.primary)).toBe(label);
    expect(document.getElementById('studio-review')).toBeNull();
    expect(field.hidden).toBe(false);
    expect(field.textContent).toBe(text);
    expect(field.childElementCount).toBe(0);
});

test('restores clickable timestamps through multiple revisions without showing the raw words', async () => {
    dom.reconfigure({ url: 'file:///studio/index.html' });
    const segments = [
        { start: 0, end: 5, text: 'созвонимся в тимс' },
        { start: 7.5, end: 11, text: 'потом обсудим релиз' },
        { start: 12, end: 16, text: 'до завтра' }
    ];
    const text = 'Созвонимся в Teams.\n\n— Потом обсудим релиз [имя неразборчиво].\n— До завтра!';
    const original = { id: 'original', segments: [{ start: 88, end: 90, text: 'other run' }] };
    const source = { id: 'run', segments };
    const proofread = { id: 'clean', kind: 'proofread', baseVersionId: 'run', segments: [], text: 'Созвонимся в Teams. Потом обсудим релиз. До завтра.' };
    studio.primary = { id: 'checked', kind: 'reviewed', baseVersionId: 'clean', segments: [], text };
    const versions = [original, source, proofread, studio.primary];
    studio.material = { canReprocess: true, versions };
    studio.app = { controllers: { transcription: { formatTimestamp: String } } };
    const field = studio.library.detailText = document.getElementById('library-detail-text');
    field.textContent = text;
    const player = document.getElementById('studio-audio');
    player.pause = jest.fn();
    player.play = jest.fn().mockResolvedValue();
    studio.transcript({ audioFilePath: '/audio/мой файл.webm' });
    const rows = [...document.querySelectorAll('.studio-segment')];
    expect(rows.map(row => row.querySelector('button').textContent)).toEqual(['0', '7.5', '12']);
    expect(rows.map(row => row.querySelector('span').textContent)).toEqual([
        'Созвонимся в Teams.', '— Потом обсудим релиз [имя неразборчиво].', '— До завтра!'
    ]);
    expect(field.textContent).toBe(text);
    expect(field.hidden).toBe(true);
    rows[1].querySelector('button').click();
    expect(player.currentTime).toBe(7.5);
    expect(player.play).toHaveBeenCalledTimes(1);
    player.ontimeupdate();
    expect(rows[1].classList.contains('playing')).toBe(true);
    expect(timedSegments(proofread, versions).map(s => s.text).join('')).toBe(proofread.text);
    expect(timedSegments(source, versions)).toBe(segments);
    expect(studio.primary.segments).toEqual([]);
});

test('keeps new words, skips deleted noise and retains later times after a manual edit', () => {
    const source = { id: 'a', segments: [
        { start: 1, end: 4, text: '[шум]' },
        { start: 5, end: 10, text: 'рассмотрим план' },
        { start: 20, end: 28, text: 'да да хорошо' }
    ] };
    const edit = { kind: 'edited', text: 'Рассмотрим новый план.\nДа, да, хорошо.', baseVersionId: 'a' };
    const rows = timedSegments(edit, [source]);
    expect(rows.map(s => s.start)).toEqual([5, 20]);
    expect(rows.map(s => s.text).join('')).toBe(edit.text);
    expect(rows[1].text).toBe('Да, да, хорошо.');
});

test('falls back to plain text without a timed ancestor or with unrelated edits', () => {
    const version = { id: 'x', baseVersionId: 'y', text: 'Новый текст', kind: 'edited' };
    expect(timedSegments(version, [])).toEqual([]);
    expect(timedSegments(version, [version, { id: 'y', baseVersionId: 'x' }])).toEqual([]);
    expect(timedSegments(version, [{ id: 'y', segments: [{ start: 0, end: 1, text: 'другое' }] }])).toEqual([]);
});
