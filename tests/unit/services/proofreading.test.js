const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const config = require('../../../src/config');
const Store = require('../../../src/services/transcriptionStoreService');
const CallLibrary = require('../../../src/services/callLibrary');
const { runCodex } = require('../../../src/services/codexService');

jest.mock('child_process', () => ({ execFile: jest.fn() }));
jest.mock('../../../src/config', () => ({ get: jest.fn() }));
jest.mock('../../../src/services/ollamaService', () => ({ generateTranscriptionMeta: async () => ({}) }));
jest.mock('../../../src/services/codexService', () => ({
    ...jest.requireActual('../../../src/services/codexService'), runCodex: jest.fn()
}));

const options = { model: 'gpt-6-luna', effort: 'xhigh', allowRemote: true };
const original = 'Э-э [шум] мы не меняем бюджет 15,5 млн (смех) а срок 21 мая';
const cleaned = 'Мы не меняем бюджет 15,5 млн.\n\nА срок — 21 мая.';
const segments = [{ start: 0, end: 15, text: original }];
let dir, store, library, id;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-proofread-'));
    config.get.mockImplementation(key => key === 'app.dataDirectory' ? dir : undefined);
    store = new Store();
    library = new CallLibrary(store);
    id = (await store.store(original, { model: 'tiny', segments, settings: { language: 'ru' } })).id;
    runCodex.mockReset().mockResolvedValue(cleaned);
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test('saves a primary formatted version, leaving original text, timestamps and title intact', async () => {
    const title = (await store.get(id)).entry.title;
    const { versionId } = await library.proofread(id, options);
    expect(runCodex).toHaveBeenCalledTimes(1);
    expect(runCodex).toHaveBeenCalledWith(expect.stringContaining('мы не меняем'), {
        model: options.model, effort: options.effort, textOnly: true, signal: expect.any(AbortSignal)
    });
    expect(runCodex.mock.calls[0][0]).not.toMatch(/Э-э|\[шум\]|\(смех\)/);
    const reopened = new Store();
    expect((await reopened.get(id)).entry.title).toBe(title);
    expect(reopened.getVersion(id)).toMatchObject({
        id: versionId, text: cleaned, baseVersionId: 'original', model: 'tiny', kind: 'proofread', segments: [],
        settings: { language: 'ru', proofread: { model: options.model, effort: options.effort } }
    });
    expect(reopened.getVersion(id, 'original')).toMatchObject({ text: original, segments });
    expect(reopened.selectVersion(id, 'original').text).toBe(original);
});

test('strips recognized markers but retains uncertain speech, names, signs and technical terms', async () => {
    const text = '[BLANK_AUDIO] [ Фоновый шум ] эээ у Ирины (в отпуске) [неразборчиво] C++ и -15%';
    id = (await store.store(text)).id;
    const result = 'У Ирины (в отпуске) [неразборчиво] C++ и -15%.';
    for (const change of ['C', '15%']) {
        runCodex.mockResolvedValueOnce(change === 'C' ? result.replace('C++', change) : result.replace('-15%', change));
        if (change === 'C') runCodex.mockResolvedValueOnce('REJECT');
        await expect(library.proofread(id, options)).rejects.toThrow('отклонён');
    }
    runCodex.mockResolvedValueOnce(result);
    await library.proofread(id, options);
    expect(store.getVersion(id).text).toBe(result);
});

test.each([{ allowRemote: false }, { model: '--flag' }, { effort: 'custom' }, { extra: 'unexpected' }])(
    'rejects invalid IPC settings %j before sending text', async patch => {
        await expect(library.proofread(id, { ...options, ...patch })).rejects.toThrow('параметры');
        expect(runCodex).not.toHaveBeenCalled();
    });

test('skips partial, empty and noise-only input and rejects unsafe ids', async () => {
    for (const [text, partial] of [['', false], ['[музыка]', false], [original, true]]) {
        const entry = await store.store(text, { partial });
        await expect(library.proofread(entry.id, options)).rejects.toThrow();
    }
    await expect(library.proofread('../entry', options)).rejects.toThrow('Invalid call ID');
    expect(runCodex).not.toHaveBeenCalled();
});

test.each(['не ', '15,5', '21 мая'])('locally rejects a changed or dropped protected value %s', async word => {
    runCodex.mockResolvedValueOnce(cleaned.replace(word, word === '15,5' ? '155' : ''));
    await expect(library.proofread(id, options)).rejects.toThrow('отклонён');
    expect(runCodex).toHaveBeenCalledTimes(1);
    expect(store.getVersions(id)).toHaveLength(1);
});

test.each([
    ['созвонимся в тимс Тим с нами', 'Созвонимся в Teams. Тим с нами.'],
    ['на гит хабе открой пул реквест', 'На GitHub открой pull request.'],
    ['присылай мне от чёт за май', 'Присылай мне отчёт за май.']
])('accepts a contextual correction only after a separate review of %s', async (text, candidate) => {
    id = (await store.store(text)).id;
    const settings = { model: 'gpt-6.2-sol', effort: 'medium' };
    runCodex.mockResolvedValueOnce(candidate).mockResolvedValueOnce('APPROVE');
    await library.proofread(id, { ...options, ...settings });
    expect(runCodex).toHaveBeenCalledTimes(2);
    const [review, request] = runCodex.mock.calls[1];
    expect(request).toEqual({ ...settings, textOnly: true, signal: runCodex.mock.calls[0][1].signal });
    expect(JSON.parse(review.split('\n').pop())).toEqual({ original: text, candidate });
    expect(store.getVersion(id)).toMatchObject({ kind: 'proofread', text: candidate });
    expect(store.getVersion(id, 'original').text).toBe(text);
});

test.each([
    [cleaned.replace('Мы ', ''), 'REJECT'],
    [cleaned.replace('бюджет ', ''), 'REJECT'],
    [cleaned.replace('мая', 'июня'), 'REJECT'],
    [cleaned.replace('млн', 'млрд'), 'REJECT'],
    [cleaned.replace('Мы', 'Иван'), 'APPROVE or REJECT'],
    [cleaned.replace('Мы', 'Они'), '']
])('keeps the original if semantic review rejects a change or is inconclusive (%s)', async (candidate, verdict) => {
    runCodex.mockResolvedValueOnce(candidate).mockResolvedValueOnce(verdict);
    await expect(library.proofread(id, options)).rejects.toThrow('отклонён');
    expect(runCodex).toHaveBeenCalledTimes(2);
    expect(store.getVersions(id)).toHaveLength(1);
    expect(store.getVersion(id).text).toBe(original);
});

test('a failed semantic review for a later fragment cannot publish a partially reviewed transcript', async () => {
    const text = 'Один два три. '.repeat(590) + 'созвонимся в тимс';
    id = (await store.store(text)).id;
    const echo = input => JSON.parse(input.split('\n').pop());
    runCodex.mockImplementationOnce(echo).mockImplementationOnce(input => echo(input).replace('тимс', 'Teams'))
        .mockRejectedValueOnce(new Error('offline'));
    await expect(library.proofread(id, options)).rejects.toThrow('offline');
    expect(runCodex).toHaveBeenCalledTimes(3);
    expect(store.getVersions(id)).toHaveLength(1);
    expect(store.getVersion(id).text).toBe(text);
});

test('refuses to overwrite a manually selected version during processing', async () => {
    runCodex.mockImplementationOnce(() => {
        const edit = store.addVersion(id, 'Ручная правка', {}, 'edited');
        store.selectVersion(id, edit.id);
        return cleaned;
    });
    await expect(library.proofread(id, options)).rejects.toThrow('изменилась');
    expect(store.getVersion(id).text).toBe('Ручная правка');
    await expect(library.proofread(id, options)).rejects.toThrow('исходный');
    expect(runCodex).toHaveBeenCalledTimes(1);
});

test('publishes long text only after all chunks succeed and releases the lock on failure', async () => {
    const text = 'Один два три. '.repeat(960).trim();
    id = (await store.store(text)).id;
    const echo = input => JSON.parse(input.split('\n').pop());
    runCodex.mockImplementationOnce(echo).mockRejectedValueOnce(new Error('offline')).mockImplementation(echo);
    await expect(library.proofread(id, options)).rejects.toThrow('offline');
    expect(store.getVersions(id)).toHaveLength(1);
    await library.proofread(id, { ...options, effort: 'medium' });
    expect(store.getVersion(id).text.replace(/\s+/g, ' ')).toBe(text);
    expect(runCodex).toHaveBeenCalledTimes(4);
});

test('passes explicit effort to Codex without altering quick mode or exposing input in argv', async () => {
    const run = jest.requireActual('../../../src/services/codexService').runCodex;
    execFile.mockImplementation((cmd, args, settings, done) => {
        done(null, cleaned);
        return { stdin: { on: jest.fn(), end: jest.fn() } };
    });
    await expect(run(original, { effort: 'bad-flag' })).rejects.toThrow('reasoning effort');
    await run(original, { model: options.model, effort: 'xhigh', textOnly: true });
    await run(original, { quick: true });
    expect(execFile.mock.calls[0][1]).toEqual(expect.arrayContaining([options.model, 'model_reasoning_effort="xhigh"', '--ignore-rules']));
    expect(execFile.mock.calls[0][1].join(' ')).not.toContain(original);
    expect(execFile.mock.calls[1][1]).toContain('model_reasoning_effort="low"');
});

test('proofreads the new full run even if an earlier primary was empty and keeps all previous versions', async () => {
    id = (await store.store('')).id;
    const source = store.addVersion(id, 'новый текст', { model: 'large', segments: [{ text: 'новый текст', start: 0, end: 5 }] });
    runCodex.mockResolvedValueOnce('Новый текст.');
    const { versionId } = await library.proofread(id, { ...options, versionId: source.id });
    expect(JSON.parse(runCodex.mock.calls[0][0].split('\n').pop())).toBe(source.text);
    expect(store.getVersion(id)).toMatchObject({
        id: versionId, kind: 'proofread', baseVersionId: source.id, model: 'large', text: 'Новый текст.', segments: []
    });
    expect(store.getVersions(id).map(v => v.kind)).toEqual(['original', 'reprocessed', 'proofread']);
    expect(store.getVersion(id, source.id)).toEqual(source);
});

test('rejects invalid, edited, empty and incomplete rerun sources without sending any text', async () => {
    const edited = store.addVersion(id, 'ручной текст', {}, 'edited');
    const empty = store.addVersion(id, '  ');
    const partial = store.addVersion(id, 'фрагмент', { partial: true });
    for (const versionId of [null, 1, '', '../x', 'missing', 'original', edited.id, empty.id, partial.id]) {
        await expect(library.proofread(id, { ...options, versionId })).rejects.toThrow();
    }
    expect(runCodex).not.toHaveBeenCalled();
    expect(store.getVersion(id).id).toBe('original');
});

test('failure during a rerun keeps the selected version and the new raw transcript', async () => {
    const edited = store.addVersion(id, 'ручной текст', {}, 'edited');
    store.selectVersion(id, edited.id);
    const source = store.addVersion(id, 'новый текст');
    runCodex.mockRejectedValueOnce(new Error('offline'));
    await expect(library.proofread(id, { ...options, versionId: source.id })).rejects.toThrow('offline');
    expect(store.getVersion(id).id).toBe(edited.id);
    expect(store.getVersion(id, source.id).text).toBe('новый текст');
    expect(store.getVersions(id)).toHaveLength(3);
});

test('retries a rejected passage and publishes only verified edits with exact offsets for the originals', async () => {
    const first = 'созвонимся в тимс. '.repeat(24).trim();
    const second = 'Бюджет 15,5 млн не меняется. '.repeat(17).trim();
    const third = 'Анна предложила релиз после проверки качества всей командой на следующей неделе.';
    const text = [first, second, third].join('\n');
    id = (await store.store(text)).id;
    const corrected = first.replace(/тимс/g, 'Teams');
    runCodex.mockResolvedValueOnce(text.replace('15,5', '155'))
        .mockResolvedValueOnce(JSON.stringify({ 0: corrected, 1: second.replace('не ', ''), 2: 'Анна одобрила релиз.' }))
        .mockResolvedValueOnce(JSON.stringify({ 0: 'APPROVE', 1: 'APPROVE', 2: 'REJECT' }));
    const progress = jest.fn();
    const saved = await library.proofread(id, options, progress);
    expect(progress.mock.calls.map(([event]) => event.stage)).toEqual([
        'Вычитка', 'Повторная вычитка коротких отрывков', 'Сверка коротких отрывков'
    ]);
    expect(runCodex).toHaveBeenCalledTimes(3);
    const input = call => JSON.parse(runCodex.mock.calls[call][0].split('\n').pop());
    expect(input(1)).toEqual({ 0: first, 1: second, 2: third });
    expect(Object.keys(input(2))).toEqual(['0', '2']);
    const version = new Store().getVersion(id);
    expect(saved.unverifiedCount).toBe(2);
    expect(version.text).toBe([corrected, second, third].join('\n\n'));
    const ranges = version.settings.proofread.unverified;
    expect(ranges.map(({ start, end }) => version.text.slice(start, end))).toEqual([second, third]);
    expect(ranges[0].reason).toMatch(/отрицание/);
    expect(ranges[1].reason).toMatch(/смысла/);
    expect(store.getVersion(id, 'original').text).toBe(text);
});

test('accepts a safe retry and retains a missing fragment without trusting malformed approval', async () => {
    const first = 'слово '.repeat(78).trim();
    const second = 'созвонимся в тимс. '.repeat(28).trim();
    const third = 'На запуск выделили 10 дней.';
    id = (await store.store([first, second, third].join('\n'))).id;
    runCodex.mockResolvedValueOnce('Запуск переносится на 5 дней.')
        .mockResolvedValueOnce(JSON.stringify({ 0: first + '.', 1: second.replace('тимс', 'Teams') }))
        .mockResolvedValueOnce('APPROVE');
    await library.proofread(id, options);
    const version = store.getVersion(id);
    expect(version.text).toBe([first + '.', second, third].join('\n\n'));
    expect(version.settings.proofread.unverified).toHaveLength(2);
});

test('a rejected short tail does not discard an approved preceding chunk', async () => {
    const text = 'Один два три. '.repeat(590) + 'Срок 21 мая.';
    id = (await store.store(text)).id;
    runCodex.mockImplementationOnce(input => JSON.parse(input.split('\n').pop()).toUpperCase())
        .mockResolvedValueOnce('Срок 1 мая.');
    await library.proofread(id, options);
    const version = store.getVersion(id);
    const [range] = version.settings.proofread.unverified;
    expect(version.text.startsWith('ОДИН ДВА ТРИ.')).toBe(true);
    expect(version.text.slice(range.start, range.end)).toMatch(/Срок 21 мая\.$/);
});

test('does not make a new version if no retry was verified', async () => {
    id = (await store.store('Проект 21. '.repeat(85))).id;
    runCodex.mockResolvedValueOnce('Проект 22.').mockResolvedValueOnce('invalid response');
    await expect(library.proofread(id, options)).rejects.toThrow('отклонён');
    expect(store.getVersions(id)).toHaveLength(1);
});

test.each(['edited', 'reviewed', 'proofread', 'reprocessed', 'resumed'])(
    'manual proofreading uses the saved %s primary and preserves its history', async kind => {
        const version = store.addVersion(id, 'слова из версии', { baseVersionId: 'original' }, kind, true);
        runCodex.mockResolvedValueOnce('Слова из версии.');
        const saved = await library.proofread(id, { ...options, primaryVersionId: version.id });
        expect(JSON.parse(runCodex.mock.calls[0][0].split('\n').pop())).toBe(version.text);
        expect(store.getVersion(id)).toMatchObject({
            id: saved.versionId, baseVersionId: version.id, kind: 'proofread', text: 'Слова из версии.'
        });
        expect(store.getVersion(id, version.id)).toEqual(version);
        expect(store.getVersion(id, 'original')).toMatchObject({ text: original, segments });
    });

test('manual proofreading supports legacy plain text without an audio source', async () => {
    const entry = await store.store(original);
    await library.proofread(entry.id, { ...options, primaryVersionId: 'original' });
    expect(store.getVersions(entry.id).map(version => version.text)).toEqual([original, cleaned]);
});

test('never sends a stale primary, invalid request or an incomplete transcript on a manual run', async () => {
    const version = store.addVersion(id, 'замена', {}, 'edited', true);
    for (const patch of [
        { primaryVersionId: 'original' }, { primaryVersionId: '../other' }, { primaryVersionId: null },
        { versionId: version.id }, { allowRemote: false }
    ]) {
        await expect(library.proofread(id, { ...options, primaryVersionId: version.id, ...patch })).rejects.toThrow();
    }
    const partial = store.addVersion(id, 'неполная запись', { partial: true }, 'resumed', true);
    await expect(library.proofread(id, { ...options, primaryVersionId: partial.id })).rejects.toThrow();
    expect(runCodex).not.toHaveBeenCalled();
});

test('reports numbered parts and verification without returning transcript content', async () => {
    const first = 'синтетический текст '.repeat(380).trim() + '.';
    const last = 'другая строка '.repeat(50).trim();
    id = (await store.store(first + '\n' + last)).id;
    const progress = jest.fn();
    runCodex.mockResolvedValueOnce(first).mockResolvedValueOnce(last.replace('строка', 'строчка')).mockResolvedValueOnce('APPROVE');
    await library.proofread(id, options, progress);
    expect(progress.mock.calls.map(([event]) => event)).toEqual([
        { stage: 'Вычитка', part: 1, total: 2 },
        { stage: 'Вычитка', part: 2, total: 2 },
        { stage: 'Сверка смысла и фактов', part: 2, total: 2 }
    ]);
});

test('cancel aborts only the requested job and discards a late response before any writes', async () => {
    let finish;
    runCodex.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const work = library.proofread(id, options);
    const signal = runCodex.mock.calls[0][1].signal;
    expect(library.cancel('different', 'proofread')).toBe(false);
    expect(library.cancel(id, 'summary')).toBe(false);
    expect(signal.aborted).toBe(false);
    expect(library.cancel(id, 'proofread')).toBe(true);
    expect(signal.aborted).toBe(true);
    expect(library.cancel(id, 'proofread')).toBe(false);
    finish(cleaned);
    await expect(work).resolves.toEqual({ canceled: true });
    expect(store.getVersions(id)).toHaveLength(1);
    expect(store.getVersion(id).text).toBe(original);
    await library.proofread(id, options);
    expect(store.getVersions(id)).toHaveLength(2);
});

test('cancellation during the first part skips all subsequent requests', async () => {
    const entry = await store.store('первый раздел '.repeat(700));
    runCodex.mockImplementationOnce((prompt, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const work = library.proofread(entry.id, options);
    expect(library.cancel(entry.id, 'proofread')).toBe(true);
    await expect(work).resolves.toEqual({ canceled: true });
    expect(runCodex).toHaveBeenCalledTimes(1);
    expect(store.getVersions(entry.id)).toHaveLength(1);
});

test('refuses malformed cancellation requests', () => {
    expect(() => library.cancel('../x', 'summary')).toThrow('Invalid');
    expect(() => library.cancel(id, 'other')).toThrow('Invalid');
});
