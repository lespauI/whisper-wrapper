const axios = require('axios');
const { execFile } = require('child_process');
const config = require('../../../src/config');
const CallLibrary = require('../../../src/services/callLibrary');
const { runCodex } = require('../../../src/services/codexService');

jest.mock('axios', () => ({ post: jest.fn() }));
jest.mock('child_process', () => ({ execFile: jest.fn() }));
jest.mock('../../../src/config', () => ({ get: jest.fn() }));
jest.mock('../../../src/services/codexService', () => ({ DEFAULT_CODEX_MODEL: 'test-codex', runCodex: jest.fn() }));

const original = { id: 'original', kind: 'original', date: '2026-01-02T00:00:00Z', text: 'Original synthetic transcript.' };
const edited = { id: 'version-two', kind: 'edited', date: '2026-01-03T00:00:00Z', text: 'Edited synthetic transcript.' };
const request = { provider: 'codex', model: 'test-codex', versionId: edited.id, prompt: 'Summarize in one line', allowRemote: true };
let store;
let library;

beforeEach(() => {
    jest.resetAllMocks();
    store = {
        get: jest.fn().mockResolvedValue({ entry: { id: 'one', primaryVersionId: edited.id }, text: edited.text }),
        getVersions: jest.fn().mockReturnValue([original, edited]),
        getVersion: jest.fn().mockReturnValue(edited),
        saveCallResult: jest.fn()
    };
    library = new CallLibrary(store);
});

it('returns metadata without transcript text and replaces the retired default Claude model', async () => {
    config.get.mockImplementation(key => key === 'meetingNotes.claudeModel' ? 'claude-sonnet-4-20250514' : undefined);
    const response = await library.studioSettings('one');
    expect(response).toMatchObject({ primary: edited.id, ollamaLocal: true, models: { codex: 'test-codex', claude: 'sonnet' } });
    expect(response.versions).toMatchObject([{ id: original.id, kind: original.kind }, { id: edited.id, kind: edited.kind }]);
    expect(JSON.stringify(response)).not.toContain('transcript.');
    expect(runCodex).not.toHaveBeenCalled();
});

it('sends only the selected source to text-only Codex and leaves transcript metadata intact', async () => {
    store.getVersion.mockReturnValue({ ...original, partial: true });
    runCodex.mockResolvedValue(' Synthetic output. ');
    const result = await library.studioRun('one', { ...request, versionId: original.id });
    expect(store.getVersion).toHaveBeenCalledWith('one', original.id);
    const [prompt, options] = runCodex.mock.calls[0];
    expect(prompt).toContain(original.text);
    expect(prompt).toContain('transcript is incomplete');
    expect(prompt).not.toContain(edited.text);
    expect(options).toMatchObject({ model: 'test-codex', textOnly: true });
    expect(result).toMatchObject({ text: 'Synthetic output.', sourceDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(store.saveCallResult).not.toHaveBeenCalled();
});

it.each([
    [null, /параметры/],
    [{ ...request, provider: 'other' }, /параметры/],
    [{ ...request, model: '--flag' }, /параметры/],
    [{ ...request, versionId: '../source' }, /параметры/],
    [{ ...request, prompt: 'x'.repeat(20001) }, /параметры/],
    [{ ...request, text: 'Synthetic override' }, /параметры/],
    [{ ...request, allowRemote: false }, /Подтвердите/]
])('rejects invalid or unconfirmed requests before the provider runs', async (options, error) => {
    await expect(library.studioRun('one', options)).rejects.toThrow(error);
    expect(store.getVersion).not.toHaveBeenCalled();
    expect(runCodex).not.toHaveBeenCalled();
});

it('rejects an invalid entry or a version outside the selected entry', async () => {
    await expect(library.studioRun('../one', request)).rejects.toThrow('Invalid call ID');
    await expect(library.studioRun('one', { ...request, versionId: 'missing' })).rejects.toThrow('Эта версия текста недоступна');
    expect(runCodex).not.toHaveBeenCalled();
});

it('uses the configured Ollama API and distinguishes local models, cloud models and remote endpoints', async () => {
    const local = { ...request, provider: 'ollama', model: 'synthetic:1b', allowRemote: false };
    axios.post.mockResolvedValue({ data: { response: 'Synthetic output' } });
    await expect(library.studioRun('one', local)).resolves.toMatchObject({ text: 'Synthetic output' });
    expect(axios.post).toHaveBeenCalledWith('http://localhost:11434/api/generate',
        expect.objectContaining({ model: local.model, prompt: expect.stringContaining(edited.text) }),
        expect.objectContaining({ maxRedirects: 0, proxy: false }));
    await expect(library.studioRun('one', { ...local, model: 'synthetic:cloud' })).rejects.toThrow('Подтвердите');
    config.get.mockImplementation(key => key === 'ollama.endpoint' ? 'https://ollama.example' : undefined);
    await expect(library.studioRun('one', local)).rejects.toThrow('Подтвердите');
    expect(axios.post).toHaveBeenCalledTimes(1);
});

it('provides Claude the request on stdin with tools and MCP disabled', async () => {
    const stdin = { on: jest.fn(), end: jest.fn() };
    execFile.mockImplementation((_command, _args, _options, callback) => {
        setImmediate(() => callback(null, JSON.stringify({ result: 'Synthetic output', modelUsage: { 'synthetic-model': {} } })));
        return { stdin };
    });
    await expect(library.studioRun('one', { ...request, provider: 'claude', model: 'sonnet' })).resolves.toMatchObject({
        text: 'Synthetic output', resolvedModel: 'synthetic-model'
    });
    expect(execFile).toHaveBeenCalledWith('claude', expect.arrayContaining(['--restricted', '--tools', '', '--strict-mcp-config', '--model', 'sonnet']),
        expect.objectContaining({ cwd: expect.stringContaining('whisper-claude-') }), expect.any(Function));
    expect(execFile.mock.calls[0][1].join(' ')).not.toContain(edited.text);
    expect(stdin.end).toHaveBeenCalledWith(expect.stringContaining(edited.text));
});

const question = { ids: ['one', 'two'], question: 'What did the group decide?', previousQuestions: ['What was discussed?'], confirmed: true };

it('uses only selected primary texts for Sol and verifies returned citations', async () => {
    store.get.mockImplementation(id => Promise.resolve({
        entry: { id, title: 'Private name', primaryVersionId: 'v-' + id, partial: id === 'two' },
        text: id === 'one' ? original.text : edited.text
    }));
    const result = { findings: [{ text: 'Synthetic interpretation.', references: [{ id: 'two', quote: edited.text }] }] };
    runCodex.mockResolvedValue(JSON.stringify(result));
    await expect(library.ask(question)).resolves.toEqual({ findings: [{ text: 'Synthetic interpretation.', references: [
        { id: 'two', quote: edited.text, partial: true, versionId: 'v-two' }
    ] }] });
    expect(store.get.mock.calls).toEqual([['one'], ['two']]);
    const [prompt, options] = runCodex.mock.calls[0];
    expect(prompt).toContain(original.text);
    expect(prompt).toContain(edited.text);
    expect(prompt).toContain(question.previousQuestions[0]);
    expect(prompt).not.toContain('Private name');
    expect(prompt).not.toContain('v-two');
    expect(options).toMatchObject({ model: 'test-codex', textOnly: true });
});

it.each([
    [{ ...question, ids: [] }, /восьми материалов/],
    [{ ...question, ids: Array.from({ length: 9 }, (_, i) => String(i)) }, /восьми материалов/],
    [{ ...question, ids: ['one', 'one'] }, /восьми материалов/],
    [{ ...question, ids: ['../one'] }, /восьми материалов/],
    [{ ...question, previousQuestions: Array(8).fill('Context') }, /новый диалог/],
    [{ ...question, confirmed: false }, /Подтвердите/]
])('rejects invalid questions or missing consent before reading sources', async (options, error) => {
    await expect(library.ask(options)).rejects.toThrow(error);
    expect(store.get).not.toHaveBeenCalled();
    expect(runCodex).not.toHaveBeenCalled();
});

it.each([
    ['outside', edited.text],
    ['one', original.text],
    ['one', '']
])('rejects unverified refs even when supplied as well-formed JSON', async (id, quote) => {
    runCodex.mockResolvedValue(JSON.stringify({ findings: [{ text: 'Unverified answer', references: [{ id, quote }] }] }));
    await expect(library.ask({ ...question, ids: ['one'] })).rejects.toThrow('не удалось проверить');
});

it('enforces the aggregate UTF-8 prompt cap with complete, untruncated source selection', async () => {
    store.get.mockImplementation(id => Promise.resolve({ entry: { id }, text: 'я'.repeat(65000) }));
    await expect(library.ask(question)).rejects.toThrow('слишком велики');
    store.get.mockImplementation(id => Promise.resolve({ entry: { id }, text: '"'.repeat(65000) }));
    await expect(library.ask(question)).rejects.toThrow('общий лимит');
    expect(runCodex).not.toHaveBeenCalled();
});

it('preserves an explicit no-match answer', async () => {
    runCodex.mockResolvedValue('{"findings":[]}');
    await expect(library.ask({ ...question, ids: ['one'] })).resolves.toEqual({ findings: [] });
});
