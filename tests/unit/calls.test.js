const fs = require('fs');
const { execFile } = require('child_process');
const { desktopCapturer, ipcMain, BrowserWindow, Notification, screen } = require('electron');
const { MeetingWatcher, checkYab } = require('../../src/services/yabMeetings');
const setupCallHandlers = require('../../src/main/callHandlers');
const CallLibrary = require('../../src/services/callLibrary');
const { runCodex, listCodexModels } = require('../../src/services/codexService');

jest.mock('electron', () => ({
    BrowserWindow: jest.fn(), Notification: jest.fn(),
    screen: { getCursorScreenPoint: jest.fn(), getDisplayNearestPoint: jest.fn() },
    desktopCapturer: { getSources: jest.fn() }, ipcMain: { handle: jest.fn() }
}));
jest.mock('child_process', () => ({ execFile: jest.fn() }));
jest.mock('../../src/config', () => ({ get: jest.fn() }));
jest.mock('../../src/services/codexService', () => ({
    ...jest.requireActual('../../src/services/codexService'), listCodexModels: jest.fn(), runCodex: jest.fn()
}));

afterEach(() => {
    jest.resetAllMocks();
    jest.useRealTimers();
});

it.each([
    ['https://meet.google.com/abc-defg-hij?authuser=1', 'Google Meet'],
    ['https://example.zoom.us/j/1234?pwd=hidden', 'Zoom'],
    ['https://app.zoom.us/wc/1234/join', 'Zoom'],
    ['https://teams.microsoft.com/l/meetup-join/19%3a', 'Teams'],
    ['https://teams.live.com/meet/123', 'Teams'],
    ['https://teams.cloud.microsoft/v2/#/meeting/123', 'Teams'],
    ['https://meet.google.com/', null],
    ['https://meet.google.com.evil.example/abc-defg-hij', null],
    ['https://notzoom.us/j/123', null],
    ['https://teams.microsoft.com/v2/', null]
])('detects only meeting links %s', async (url, provider) => {
    execFile.mockImplementation((cmd, args, options, done) => {
        const run = new Function('native_context', 'tabs', args[1]);
        const text = run(() => ({ activeTab: { url, id: 1 } }), () => []);
        done(null, JSON.stringify({ content: [{ text }] }));
    });
    expect(await checkYab()).toMatchObject({ provider, id: provider ? expect.stringMatching(/^-?\d+$/) : '' });
});

it.each([
    ['https://meet.google.com', 'https://meet.google.com/abc-defg-hij', 'Google Meet'],
    ['https://app.zoom.us', 'https://app.zoom.us/wc/1234/join?pwd=hidden', 'Zoom'],
    ['https://teams.cloud.microsoft', 'https://teams.cloud.microsoft/v2/#/meeting/123', 'Teams'],
    ['https://meet.google.com', 'https://meet.google.com/', null],
    ['https://meet.google.com', 'https://meet.google.com.evil.example/abc-defg-hij', null],
    ['https://meet.google.com', 'https://app.zoom.us/j/1234', null]
])('resolves an origin-only Yab tab by its short ID for %s and %s', async (url, address, provider) => {
    const activeTab = { url, id: 'aabbccdd-1111' };
    execFile.mockImplementation((cmd, args, options, done) => {
        const run = new Function('native_context', 'tabs', args[1]);
        const text = run(() => ({ activeTab }), () => [
            { id: '12345678', line: '12345678 [user] Other call, https://meet.google.com/aaa-bbbb-ccc' },
            { id: 'AABBCCDD', line: 'AABBCCDD [user] (in focus) https://meet.google.com/bad-fake-url, ' + address }
        ]);
        expect(text).not.toContain('https://');
        expect(text).not.toContain('hidden');
        done(null, JSON.stringify({ content: [{ text }] }));
    });
    const result = await checkYab();
    expect(result.provider).toBe(provider);
    if (provider) expect(result.tabId).toBe(activeTab.id);
});

it('deduplicates meetings, stops polling and returns no tab content', async () => {
    jest.useFakeTimers();
    execFile.mockImplementation((cmd, args, options, done) => {
        const run = new Function('native_context', args[1]);
        const text = run(() => ({ activeTab: { url: 'https://zoom.us/j/1234?pwd=secret', id: 4 } }));
        expect(text).not.toContain('secret');
        done(null, JSON.stringify({ content: [{ text: text + '\n(1 step)' }] }));
    });
    const emit = jest.fn();
    const watcher = new MeetingWatcher(emit);
    watcher.start();
    await jest.advanceTimersByTimeAsync(20000);
    watcher.stop();
    await jest.advanceTimersByTimeAsync(20000);
    expect(execFile).toHaveBeenCalledTimes(3);
    expect(emit.mock.calls.filter(([state]) => state.provider)).toEqual([[{ provider: 'Zoom', notify: true }]]);
});

it('refreshes the banner on return and notifies once per room, even in a reused tab', async () => {
    jest.useFakeTimers();
    const meet = 'https://meet.google.com/abc-defg-hij';
    const urls = [meet, 'https://zoom.us/j/1234', meet + '?authuser=2', 'https://meet.google.com/abc-defg-klm'];
    execFile.mockImplementation((cmd, args, options, done) => {
        const run = new Function('native_context', args[1]);
        const text = run(() => ({ activeTab: { url: urls.shift(), id: 1 } }));
        done(null, JSON.stringify({ content: [{ text }] }));
    });
    const emit = jest.fn();
    const watcher = new MeetingWatcher(emit);
    watcher.start();
    await jest.advanceTimersByTimeAsync(30000);
    watcher.stop();
    expect(emit.mock.calls.map(([state]) => state)).toEqual([
        { provider: 'Google Meet', notify: true },
        { provider: 'Zoom', notify: true },
        { provider: 'Google Meet', notify: false },
        { provider: 'Google Meet', notify: true }
    ]);
});

it('tracks the original meeting across other tabs and reports a confirmed closure once', async () => {
    jest.useFakeTimers();
    const meeting = { id: 'aabbccdd-1111', url: 'https://meet.google.com/abc-defg-hij' };
    const mail = { id: 'eeff0011-2222', url: 'https://example.org/' };
    let activeTab = meeting;
    let visibleTabs = [meeting, mail];
    let allTabs = [{ id: 'eeff0011' }, { id: 'AABBCCDD' }];
    execFile.mockImplementation((cmd, args, options, done) => {
        const run = new Function('native_context', 'tabs', args[1]);
        const text = run(() => ({ activeTab, tabs: visibleTabs }), () => allTabs);
        expect(text).not.toContain('https://');
        done(null, JSON.stringify({ content: [{ text }] }));
    });
    const emit = jest.fn();
    const watcher = new MeetingWatcher(emit);
    watcher.start();
    await jest.advanceTimersByTimeAsync(0);
    watcher.setRecording(true);
    activeTab = mail;
    await jest.advanceTimersByTimeAsync(10000);
    visibleTabs = [mail];
    await jest.advanceTimersByTimeAsync(10000);
    allTabs = [];
    await jest.advanceTimersByTimeAsync(10000);
    expect(emit.mock.calls).toEqual([[{ provider: 'Google Meet', notify: true }], [{ monitoring: true }]]);
    allTabs = [{ id: 'eeff0011' }];
    await jest.advanceTimersByTimeAsync(30000);
    expect(emit.mock.calls.slice(2)).toEqual([[{ closed: true }]]);
    watcher.setRecording(false);
    await jest.advanceTimersByTimeAsync(10000);
    expect(emit).toHaveBeenLastCalledWith({ active: false });
    watcher.stop();
});

it('attaches a meeting detected after a manual recording starts', () => {
    const emit = jest.fn();
    const watcher = new MeetingWatcher(emit);
    watcher.setRecording(true);
    watcher.update({ provider: 'Zoom', id: '123', tabId: 'original' });
    watcher.update({ provider: 'Teams', id: '456', tabId: 'other' });
    expect(watcher.tracked.tabId).toBe('original');
    expect(emit.mock.calls).toEqual([[{ monitoring: true }]]);
    watcher.stop();
});

it('does not re-prompt for the same meeting immediately after a long recording', () => {
    jest.useFakeTimers();
    const emit = jest.fn();
    const watcher = new MeetingWatcher(emit);
    const meeting = { provider: 'Google Meet', id: 'one', tabId: 'original' };
    watcher.update(meeting);
    watcher.setRecording(true);
    jest.advanceTimersByTime(60 * 60 * 1000);
    watcher.setRecording(false);
    watcher.update(meeting);
    expect(emit.mock.calls).toEqual([[{ provider: 'Google Meet', notify: true }], [{ monitoring: true }]]);
    watcher.stop();
});

it('recognizes the last tab closing only when both Yab lists confirm it', async () => {
    execFile.mockImplementation((cmd, args, options, done) => {
        const run = new Function('native_context', 'tabs', args[1]);
        const text = run(() => ({ activeTab: null, tabs: [], hasMoreTabs: false }), () => []);
        done(null, JSON.stringify({ content: [{ text }] }));
    });
    expect(await checkYab('original')).toMatchObject({ closed: true });
});

it('reports missing Yab without leaking command lines', async () => {
    execFile.mockImplementation((cmd, args, options, done) => done({ code: 'ENOENT' }));
    await expect(checkYab()).rejects.toThrow('Install the yab CLI');
});

it('limits loopback and call IPC to the main page and requires user activation for capture', async () => {
    let capture;
    const frame = { url: 'http://localhost:3000/' };
    const webContents = { mainFrame: frame, on: jest.fn(), once: jest.fn(),
        session: { setDisplayMediaRequestHandler: callback => { capture = callback; } } };
    setupCallHandlers({ webContents }, 'http://localhost:3000', {});
    const watch = ipcMain.handle.mock.calls.find(([key]) => key === 'calls:watch')[1];
    const cancel = ipcMain.handle.mock.calls.find(([key]) => key === 'calls:cancel')[1];
    expect(() => cancel({ senderFrame: { ...frame } }, 'tx', 'proofread')).toThrow('Untrusted');
    expect(() => watch({ senderFrame: { ...frame } }, true)).toThrow('Untrusted');
    expect(() => watch({ senderFrame: frame }, 'true')).toThrow('Invalid');
    watch({ senderFrame: frame }, false);
    const callback = jest.fn();
    const request = { frame, audioRequested: true, videoRequested: true, userGesture: true };
    await capture({ ...request, userGesture: false }, callback);
    await capture({ ...request, frame: null }, callback);
    expect(desktopCapturer.getSources).not.toHaveBeenCalled();
    const source = { id: 'screen:0' };
    desktopCapturer.getSources.mockResolvedValue([source]);
    await capture(request, callback);
    expect(callback).toHaveBeenLastCalledWith({ video: source, audio: 'loopback' });
    desktopCapturer.getSources.mockRejectedValue(new Error('Denied'));
    await capture(request, callback);
    expect(callback).toHaveBeenLastCalledWith({});
});

describe('Codex library', () => {
    let service;
    let record;
    let plan;
    const draft = { title: 'Release', summary: 'Check the release', section: '## Imported 2026-01-02 Release\n\n### Summary\nDiscussed tests.', passageIds: [1] };

    beforeEach(() => {
        record = { entry: { id: 'tx', title: 'Manual title', labels: ['keep'], language: 'ru' }, text: 'Да, нужен тест. Проверим в четверг.' };
        service = new CallLibrary({
            get: jest.fn(async () => record),
            saveCallResult: jest.fn(async (id, text, fields) => Object.assign(record.entry, fields))
        });
        service.kb = jest.fn(async (command, flag, file) => {
            if (command === 'domains') return [{ metadata: { domain: 'work', status: 'active', title: 'Work' } }];
            if (command === 'plan') {
                plan = JSON.parse(fs.readFileSync(file, 'utf8'));
                return { changes: 2, plan_id: 'a'.repeat(24) };
            }
            if (command === 'get') return {
                metadata: { id: 'weekly', type: 'reference', status: 'active', domain: 'work', sources: ['old'] },
                path: 'domains/work/notes/references/weekly.md', sha256: 'abc',
                content: '1: ---\n2: {}\n3: ---\n4: # Weekly\n5: ## 2025-12-01\n6: Previous call'
            };
        });
    });

    it.each(['summary', 'knowledge'])('aborts %s generation before committing results', async kind => {
        runCodex.mockImplementationOnce(async (input, { signal }) => {
            expect(service.cancel('tx', kind)).toBe(true);
            expect(signal.aborted).toBe(true);
            return JSON.stringify(draft);
        });
        const work = kind === 'summary' ? service.summarize('tx') : service.save('tx', 'work');
        await expect(work).resolves.toEqual({ canceled: true });
        expect(service.store.saveCallResult).not.toHaveBeenCalled();
        expect(service.kb).not.toHaveBeenCalledWith('apply', expect.anything());
    });

    it('does not interrupt a knowledge write once it begins', async () => {
        runCodex.mockResolvedValueOnce(JSON.stringify(draft));
        service.apply = jest.fn(async () => {
            expect(service.cancel('tx', 'knowledge')).toBe(false);
        });
        const result = await service.save('tx', 'work');
        expect(result.entry.knowledge).toBeDefined();
        expect(service.apply).toHaveBeenCalledTimes(1);
    });

    it('defaults to Sol regardless of catalog order and availability, respecting explicit settings', async () => {
        listCodexModels.mockResolvedValue(['gpt-6.3-astra', 'gpt-6.2-sol']);
        expect((await service.models()).configured).toBe('gpt-6.2-sol');
        listCodexModels.mockRejectedValue(new Error('Offline'));
        expect(await service.models()).toEqual({ models: [], configured: 'gpt-6.2-sol', warning: 'Offline' });
        require('../../src/config').get.mockReturnValue('user-model');
        expect((await service.models()).configured).toBe('user-model');
    });

    it('generates the meeting title and summary in one request while preserving labels', async () => {
        record.entry.title = 'Transcription 01/02/2026';
        runCodex.mockResolvedValue(JSON.stringify({ title: 'Проверка релиза в четверг', summary: 'Нужен тест.', labels: ['unexpected'] }));
        const result = await service.summarize('tx');
        expect(result).toMatchObject({ title: 'Проверка релиза в четверг', labels: ['keep'], summary: 'Нужен тест.' });
        expect(runCodex).toHaveBeenCalledTimes(1);
        expect(runCodex).toHaveBeenCalledWith(expect.stringContaining(record.text), expect.objectContaining({ quick: true }));
        expect(service.store.saveCallResult).toHaveBeenCalledTimes(1);
    });

    it('previews the context instructions and keeps the full multi-topic summary for a partial call', async () => {
        record.entry.status = 'partial';
        const prompt = await service.preview('tx', 'summarize');
        expect(prompt).not.toContain('at most 5 short lines');
        expect(prompt).toContain('why it matters');
        expect(prompt).toContain('decisions from proposals');
        expect(prompt).toContain('transcript is incomplete');
        const summary = [
            'Часть разговора пропущена.',
            'На стенде произошёл сбой. Предложили сменить стенд, решение ещё не приняли.',
            '',
            'Договорённости',
            '• Релиз зависит от результата повторной проверки.',
            '',
            'Следующие шаги',
            '• Лена повторит тест в четверг после обновления.'
        ].join('\n');
        runCodex.mockResolvedValue(JSON.stringify({ title: 'Проверка релиза после обновления', summary }));
        const result = await service.summarize('tx');
        expect(runCodex).toHaveBeenCalledWith(prompt, expect.objectContaining({ quick: true }));
        expect(result.summary).toBe(summary);
    });

    it.each([true, false])('keeps agreements and action items optional, titleEdited=%s', async titleEdited => {
        record.entry.titleEdited = titleEdited;
        record.text = 'Может, поменяем стенд? Пока не решили.';
        const prompt = await service.preview('tx', 'summarize');
        expect(prompt).toContain('Договорённости');
        expect(prompt).toContain('Следующие шаги');
        expect(prompt).toContain('Omit each empty section');
        expect(prompt).toContain('unaccepted requests');
        const summary = 'Смену стенда предложили, решение пока не принято.';
        runCodex.mockResolvedValue(JSON.stringify({ title: 'Вопрос о смене стенда', summary }));
        const result = await service.summarize('tx');
        expect(runCodex).toHaveBeenCalledWith(prompt, expect.objectContaining({ quick: true }));
        expect(result.summary).toBe(summary);
    });

    it('summarizes the selected full transcript, preserving the manual title and labels', async () => {
        record.entry.titleEdited = true;
        const prompt = await service.preview('tx', 'summarize');
        expect(prompt).toContain('one string field "summary"');
        runCodex.mockResolvedValue(JSON.stringify({ title: 'Ignored', summary: 'Итог' }));
        const result = await service.summarize('tx');
        expect(result).toMatchObject({ title: 'Manual title', labels: ['keep'], summary: 'Итог' });
        expect(runCodex).toHaveBeenCalledWith(prompt, expect.objectContaining({ quick: true }));
    });

    it('preserves a title edited while Codex was running', async () => {
        runCodex.mockImplementation(async () => {
            record.entry.title = 'Моя правка';
            record.entry.titleEdited = true;
            return JSON.stringify({ title: 'Авто', summary: 'Итог' });
        });
        expect(await service.summarize('tx')).toMatchObject({ title: 'Моя правка', summary: 'Итог' });
    });

    it.each([
        'invalid JSON',
        JSON.stringify({ summary: 'Summary' }),
        JSON.stringify({ title: '   ', summary: 'Summary' }),
        JSON.stringify({ title: 'First\nSecond', summary: 'Summary' }),
        JSON.stringify({ title: 'x'.repeat(101), summary: 'Summary' }),
        JSON.stringify({ title: 'Title', summary: '' })
    ])('leaves the call unchanged on invalid Codex output %s', async output => {
        runCodex.mockResolvedValue(output);
        await expect(service.summarize('tx')).rejects.toThrow('Nothing was saved.');
        expect(service.store.saveCallResult).not.toHaveBeenCalled();
    });

    it('applies the verified source and meeting together then indexes once', async () => {
        runCodex.mockResolvedValue(JSON.stringify(draft));
        const first = service.save('tx', 'work', 'weekly');
        await expect(service.save('tx', 'work')).rejects.toThrow('already being processed');
        const { entry } = await first;
        expect(entry.knowledge.domain).toBe('work');
        expect(plan.operations[0].body).toContain('[0, 15)\nДа, нужен тест.');
        expect(runCodex).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(plan)).not.toContain(record.text);
        expect(plan.operations[1].metadata.sources).toEqual([plan.operations[0].metadata.id]);
        expect(service.kb.mock.calls.map(args => args[0])).toEqual(['domains', 'plan', 'apply', 'index', 'lint']);
        await expect(service.save('tx', 'work')).rejects.toThrow('already in');
    });

    it('inserts a new meeting in its existing series and retains prior evidence', async () => {
        runCodex.mockResolvedValue(JSON.stringify({ ...draft, existingId: 'weekly' }));
        await service.save('tx', 'work');
        expect(plan.operations[1]).toMatchObject({ action: 'update', expected_sha256: 'abc' });
        expect(plan.operations[1].body).toMatch(/Discussed tests[\s\S]*Previous call/);
        expect(plan.operations[1].metadata.sources).toContain('old');
    });

    it('refuses partial transcripts, unknown domains and invalid IDs before sending data', async () => {
        await expect(service.save('tx', '../work')).rejects.toThrow('valid knowledge domain');
        await expect(service.save('tx', 'elsewhere')).rejects.toThrow('valid knowledge domain');
        await expect(service.summarize('../data')).rejects.toThrow('Invalid call ID');
        record.entry.partial = true;
        await expect(service.save('tx', 'work')).rejects.toThrow('partial');
        expect(runCodex).not.toHaveBeenCalled();
    });

    it('previews the exact two inputs without invoking Codex or modifying the vault', async () => {
        const summary = await service.preview('tx', 'summarize');
        const knowledge = await service.preview('tx', 'save', 'work', 'Monday');
        expect(summary).toContain(record.text);
        expect(knowledge).toContain('passageIds');
        expect(JSON.parse(knowledge.split('\n').pop())).toEqual({
            context: 'Monday',
            transcript: [{ id: 1, text: 'Да, нужен тест.' }, { id: 2, text: 'Проверим в четверг.' }]
        });
        expect(runCodex).not.toHaveBeenCalled();
        expect(service.kb.mock.calls).toEqual([['domains']]);
        expect(summary).toContain('two string fields "title" and "summary"');
        runCodex.mockResolvedValueOnce(JSON.stringify({ title: 'Release review', summary: 'Summary' }))
            .mockResolvedValueOnce(JSON.stringify(draft));
        await service.summarize('tx', 'fast');
        await service.save('tx', 'work', 'Monday', 'deep');
        expect(runCodex).toHaveBeenNthCalledWith(1, summary, { model: 'fast', quick: true, signal: expect.any(AbortSignal) });
        expect(runCodex).toHaveBeenNthCalledWith(2, knowledge, { model: 'deep', cwd: service.root, signal: expect.any(AbortSignal) });
    });

    it('keeps the saved path and indexes the vault even when the library cannot be updated', async () => {
        runCodex.mockResolvedValue(JSON.stringify(draft));
        service.store.saveCallResult.mockRejectedValue(new Error('Disk full'));
        const { entry, warning } = await service.save('tx', 'work');
        expect(entry.knowledge.path).toBe(plan.operations[1].path);
        expect(warning).toContain('library');
        expect(service.kb).toHaveBeenCalledWith('index', '--embed');
    });

    it('reports an indexing failure without losing the saved path or skipping lint', async () => {
        runCodex.mockResolvedValue(JSON.stringify(draft));
        const kb = service.kb.getMockImplementation();
        service.kb.mockImplementation(async (...args) => {
            if (args[0] === 'index') throw new Error('Index failed');
            return kb(...args);
        });
        const { entry, warning } = await service.save('tx', 'work');
        expect(entry.knowledge.path).toBe(plan.operations[1].path);
        expect(warning).toBe('Index failed');
        expect(service.kb).toHaveBeenCalledWith('lint', '--changed', '--since', 'HEAD~1');
        await expect(service.save('tx', 'work')).rejects.toThrow('already in');
    });

    it('rejects a transcript split across quotations or note fields', async () => {
        record.text = ' Привет \n мир ';
        runCodex.mockResolvedValueOnce(JSON.stringify({ ...draft, passageIds: [2, 1] }))
            .mockResolvedValueOnce(JSON.stringify({ ...draft, title: 'Привет', summary: 'мир', passageIds: [2] }));
        await expect(service.save('tx', 'work')).rejects.toThrow('всю расшифровку');
        await expect(service.save('tx', 'work')).rejects.toThrow('Invalid meeting note');
        expect(service.kb).not.toHaveBeenCalledWith('plan', expect.anything(), expect.anything());
    });

    it('copies the selected occurrence exactly, even if Codex also rewrites the quote', async () => {
        record.text = '🎙 Начало.\r\n  Да,  тест!\nНет.\nДа,  тест!\nФинал.';
        runCodex.mockResolvedValue(JSON.stringify({ ...draft, passageIds: [4, 3, 4], quotes: ['Да тест.'] }));
        await service.save('tx', 'work');
        expect(plan.operations[0].body.split('\n\n').slice(1)).toEqual([
            '[24, 28)\nНет.', '[29, 39)\nДа,  тест!\n'
        ]);
        expect(JSON.stringify(plan)).not.toContain('Да тест.');
    });

    it('offers excerpts for one sentence and never sends indivisible short input', async () => {
        record.text = 'Да.';
        await expect(service.save('tx', 'work')).rejects.toThrow('слишком короткий');
        expect(runCodex).not.toHaveBeenCalled();
        record.text = '  Тест  завтра.  ';
        runCodex.mockResolvedValue(JSON.stringify({ ...draft, passageIds: [2] }));
        await service.save('tx', 'work');
        expect(plan.operations[0].body).toContain('[8, 15)\nзавтра.');
    });

    it('bounds long unpunctuated passages without splitting Unicode characters', async () => {
        record.text = 'а'.repeat(499) + '🎙'.repeat(502);
        const prompt = await service.preview('tx', 'save', 'work', '');
        const { transcript } = JSON.parse(prompt.split('\n').pop());
        expect(transcript.map(part => part.text).join('')).toBe(record.text);
        expect(transcript.every(part => part.text.length <= 1000)).toBe(true);
        runCodex.mockResolvedValue(JSON.stringify({ ...draft, passageIds: [2] }));
        await service.save('tx', 'work');
        expect(plan.operations[0].body).toContain('[500, 1000)\n' + '🎙'.repeat(500));
    });

    it('does not apply passage IDs to a changed transcript', async () => {
        runCodex.mockImplementationOnce(async () => {
            record.text = 'Другая запись. Новые данные.';
            return JSON.stringify(draft);
        });
        await expect(service.save('tx', 'work')).rejects.toThrow('Transcript changed');
        expect(service.kb.mock.calls.map(args => args[0])).toEqual(['domains']);
    });

    it('rejects mismatched and oversized transcripts before a model request', async () => {
        await expect(service.summarize('other')).rejects.toThrow('No transcript');
        record.text = 'я'.repeat(5 * 1024 * 1024 + 1);
        await expect(service.summarize('tx')).rejects.toThrow('too large');
        expect(runCodex).not.toHaveBeenCalled();
    });

    it('will not append meeting notes to an unrelated reference', async () => {
        runCodex.mockResolvedValue(JSON.stringify({ ...draft, existingId: 'weekly' }));
        const previous = await service.kb('get', 'weekly');
        service.kb.mockResolvedValueOnce(await service.kb('domains'))
            .mockResolvedValueOnce({ ...previous, content: '1: ---\n2: {}\n3: ---\n4: # Topic' });
        await expect(service.save('tx', 'work')).rejects.toThrow('no dated meetings');
    });

    it.each([undefined, null, [], '1', ['1'], [1.5], [0], [-1], [1, 3], [1, 2, 3, 4, 5, 6, 7, 8, 9]].map(ids => [ids]))(
        'rejects invalid passage selection %j before writing', async passageIds => {
            if (passageIds?.length === 9) record.text = 'Тест. '.repeat(10);
            runCodex.mockResolvedValue(JSON.stringify({ ...draft, passageIds, quotes: ['invented'] }));
            await expect(service.save('tx', 'work')).rejects.toThrow('В базу ничего не записано');
            expect(service.kb.mock.calls.map(args => args[0])).toEqual(['domains']);
            expect(service.store.saveCallResult).not.toHaveBeenCalled();
        }
    );
});

it('rejects invalid results and clears a pending poll on shutdown', async () => {
    execFile.mockImplementationOnce((cmd, args, options, done) => done(null, 'bad data'));
    await expect(checkYab()).rejects.toThrow('Cannot read');
    let complete;
    execFile.mockImplementationOnce((cmd, args, options, done) => { complete = done; });
    const emit = jest.fn();
    const watcher = new MeetingWatcher(emit);
    watcher.start();
    watcher.stop();
    complete(new Error('closed'));
    await Promise.resolve();
    expect(emit).not.toHaveBeenCalled();
});

async function detectMeeting() {
    const popup = {
        once: jest.fn(), close: jest.fn(), loadFile: jest.fn(), showInactive: jest.fn(),
        setVisibleOnAllWorkspaces: jest.fn(),
        webContents: { mainFrame: {}, ipc: { once: jest.fn() }, on: jest.fn(), setWindowOpenHandler: jest.fn() }
    };
    BrowserWindow.mockImplementation(() => popup);
    screen.getDisplayNearestPoint.mockReturnValue({ workArea: { x: 100, y: 30, width: 1200 } });
    const frame = { url: 'http://localhost:3000/', executeJavaScript: jest.fn() };
    const webContents = { mainFrame: frame, on: jest.fn(), once: jest.fn(), send: jest.fn(), isDestroyed: () => false,
        session: { setDisplayMediaRequestHandler: jest.fn() } };
    const window = { webContents, isMinimized: () => false, isDestroyed: () => false, focus: jest.fn(), show: jest.fn() };
    const library = { domains: jest.fn(), summarize: jest.fn(), save: jest.fn() };
    setupCallHandlers(window, 'http://localhost:3000', library);
    const invoke = (name, ...args) => ipcMain.handle.mock.calls.find(([key]) => key === 'calls:' + name)[1]({ senderFrame: frame }, ...args);
    execFile.mockImplementation((cmd, args, options, done) => done(null, JSON.stringify({
        content: [{ text: JSON.stringify({ id: 1, provider: 'Google Meet' }) }]
    })));
    invoke('watch', true);
    await Promise.resolve();
    return { popup, frame, window, invoke, library };
}

it.each([['stop', 'stop'], ['skip', 'continue']])('routes a silence reminder choice %s only to the recording', async (action, choice) => {
    const { popup, window, invoke, frame } = await detectMeeting();
    expect(() => invoke('recording', 'yes')).toThrow('Invalid recording');
    await invoke('reminder', 'quiet');
    expect(BrowserWindow).not.toHaveBeenCalled();
    invoke('recording', true);
    await invoke('reminder', 'closed');
    expect(BrowserWindow).not.toHaveBeenCalled();
    await invoke('reminder', 'quiet');
    expect(popup.loadFile).toHaveBeenCalledWith(expect.any(String), { query: { provider: 'Google Meet', reason: 'quiet' } });
    const choose = popup.webContents.ipc.once.mock.calls[0][1];
    await choose({ senderFrame: popup.webContents.mainFrame }, action);
    expect(window.webContents.send).toHaveBeenLastCalledWith('calls:status', { choice });
    expect(frame.executeJavaScript).not.toHaveBeenCalled();
    invoke('recording', false);
    invoke('watch', false);
});

it('opens one non-focusing reminder and starts only on a click in that popup', async () => {
    const { popup, window, frame, invoke } = await detectMeeting();
    await expect(invoke('reminder', 'yes')).rejects.toThrow('Invalid reminder');
    await invoke('reminder', true);
    await invoke('reminder', true);
    expect(BrowserWindow).toHaveBeenCalledTimes(1);
    expect(BrowserWindow).toHaveBeenCalledWith(expect.objectContaining({
        alwaysOnTop: true, show: false, x: 926, y: 48
    }));
    expect(popup.loadFile).toHaveBeenCalledWith(expect.any(String), { query: { provider: 'Google Meet' } });
    expect(popup.showInactive).toHaveBeenCalled();
    expect(window.focus).not.toHaveBeenCalled();
    expect(frame.executeJavaScript).not.toHaveBeenCalled();
    const choose = popup.webContents.ipc.once.mock.calls[0][1];
    await choose({ senderFrame: popup.webContents.mainFrame }, 'record');
    expect(window.focus).toHaveBeenCalled();
    expect(frame.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('call-record'), true);
    expect(popup.close).toHaveBeenCalled();
    invoke('watch', false);
});

it.each(['skip', 'disabled', 'manual start', 'foreign frame'])('ignores recording requests after %s', async reason => {
    const { popup, window, frame, invoke } = await detectMeeting();
    await invoke('reminder', true);
    const choose = popup.webContents.ipc.once.mock.calls[0][1];
    if (reason === 'disabled') invoke('watch', false);
    if (reason === 'manual start') await invoke('reminder', false);
    const senderFrame = reason === 'foreign frame' ? {} : popup.webContents.mainFrame;
    await choose({ senderFrame }, reason === 'skip' ? 'skip' : 'record');
    expect(frame.executeJavaScript).not.toHaveBeenCalled();
    expect(window.focus).not.toHaveBeenCalled();
    if (reason === 'skip') expect(window.webContents.send).toHaveBeenLastCalledWith('calls:status', { active: false });
    invoke('watch', false);
    expect(popup.close).toHaveBeenCalledTimes(1);
});

it('falls back to an app notification if the popup cannot load and focuses only on click', async () => {
    const { popup, window, invoke, library } = await detectMeeting();
    popup.loadFile.mockRejectedValue(new Error('Load failed'));
    Notification.isSupported = jest.fn(() => true);
    let click;
    const show = jest.fn();
    Notification.mockImplementation(() => ({ show, close: jest.fn(), on: (event, callback) => { click = callback; } }));
    await invoke('reminder', true);
    expect(show).toHaveBeenCalled();
    expect(window.focus).not.toHaveBeenCalled();
    click();
    expect(window.focus).toHaveBeenCalled();
    invoke('watch', false);
    invoke('domains');
    invoke('summarize', 'tx', 'fast');
    invoke('save', 'tx', 'work', 'test', 'deep');
    expect(library.domains).toHaveBeenCalled();
    expect(library.summarize).toHaveBeenCalledWith('tx', 'fast');
    expect(library.save).toHaveBeenCalledWith('tx', 'work', 'test', 'deep');
});

it('passes the configured model safely to Codex and rejects invalid flags', async () => {
    const { runCodex: run } = jest.requireActual('../../src/services/codexService');
    const end = jest.fn();
    execFile.mockImplementation((cmd, args, options, done) => {
        done(null, 'Summary\n');
        return { stdin: { end, on: jest.fn() } };
    });
    await expect(run('private call', { model: '--cloud' })).rejects.toThrow('Invalid Codex model');
    await expect(run('private call', { model: 'test-model', quick: true })).resolves.toBe('Summary');
    expect(execFile.mock.calls[0][1]).toEqual(expect.arrayContaining(['exec', '--model', 'test-model', '--ephemeral', 'read-only']));
    expect(execFile.mock.calls[0][1].join(' ')).not.toContain('private call');
    expect(end).toHaveBeenCalledWith('private call');
    await run('private call');
    expect(execFile.mock.calls[1][1]).toEqual(expect.arrayContaining(['--model', 'gpt-6.2-sol']));
});

it.each([
    [{ code: 'ENOENT' }, 'Install Codex'],
    [{ killed: true }, 'timed out'],
    [{ code: 1 }, 'Codex failed']
])('reports Codex errors without logging the call', async (error, message) => {
    const { runCodex: run } = jest.requireActual('../../src/services/codexService');
    execFile.mockImplementation((cmd, args, options, done) => {
        done(error, '');
        return { stdin: { end: jest.fn(), on: jest.fn() } };
    });
    await expect(run('private call', { cwd: '/tmp' })).rejects.toThrow(message);
});

it('lists selectable models from the CLI in priority order', async () => {
    const { listCodexModels } = jest.requireActual('../../src/services/codexService');
    execFile.mockImplementation((cmd, args, options, done) => done(null, JSON.stringify({ models: [
        { slug: 'beta', visibility: 'list', priority: 2 },
        { slug: 'hidden', visibility: 'hide', priority: 0 },
        { slug: '--invalid', visibility: 'list', priority: 1 },
        { slug: 'alpha', visibility: 'list', priority: 1 }
    ] })));
    expect(await listCodexModels()).toEqual(['alpha', 'beta']);
    execFile.mockImplementationOnce((cmd, args, options, done) => done(null, 'bad'));
    await expect(listCodexModels()).rejects.toThrow('no selectable models');
});

it('reports Codex waits only to the trusted window and stops the timer after an error', async () => {
    jest.useFakeTimers();
    const { invoke, library, window, frame } = await detectMeeting();
    invoke('watch', false);
    window.webContents.send.mockClear();
    const log = jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    try {
        let fail;
        library.proofread = jest.fn((id, options, report) => {
            report({ stage: 'Вычитка', part: 1, total: 3 });
            return new Promise((resolve, reject) => { fail = reject; });
        });
        const job = invoke('proofread', 'one', { model: 'gpt-6-luna', effort: 'xhigh' });
        const message = 'Вычитка · часть 1 из 3 · gpt-6-luna';
        expect(window.webContents.send).toHaveBeenCalledWith('calls:proofread-progress', { id: 'one', message });
        jest.advanceTimersByTime(30000);
        expect(window.webContents.send).toHaveBeenLastCalledWith('calls:proofread-progress', {
            id: 'one', message: message + ' · ждём ответ 30 с'
        });
        frame.url = 'https://example.com/';
        jest.advanceTimersByTime(30000);
        expect(window.webContents.send).toHaveBeenCalledTimes(2);
        fail(new Error('private data'));
        await expect(job).rejects.toThrow('private data');
        expect(log.mock.calls.flat().join('')).not.toContain('private data');
        expect(log).toHaveBeenCalledWith(expect.stringContaining('ошибка'));
        log.mockClear();
        jest.advanceTimersByTime(60000);
        expect(log).not.toHaveBeenCalled();
    } finally {
        log.mockRestore();
    }
});
