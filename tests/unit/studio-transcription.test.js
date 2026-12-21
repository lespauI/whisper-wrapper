const fs = require('fs');
const os = require('os');
const path = require('path');
const { ipcMain, dialog } = require('electron');
const config = require('../../src/config');
const IPCHandlers = require('../../src/main/ipcHandlers');
const { sliceAudio } = require('../../src/services/resumableTranscription');

jest.mock('electron', () => ({ ipcMain: { handle: jest.fn() }, dialog: { showOpenDialog: jest.fn() } }));
jest.mock('../../src/config', () => ({
    get: jest.fn(),
    getSimplified: jest.fn(() => ({ model: 'base', language: 'auto', threads: 4 }))
}));
jest.mock('../../src/services/fileService');
jest.mock('../../src/services/meetingNotesService');
jest.mock('../../src/services/recordingService');
jest.mock('../../src/services/transcriptionService');
jest.mock('../../src/services/ollamaService', () => ({
    generateTranscriptionMeta: jest.fn(async () => ({ summary: 'Synthetic summary' }))
}));
jest.mock('../../src/services/resumableTranscription', () => ({ sliceAudio: jest.fn() }));

describe('Whisper Studio transcription', () => {
    let scratch;
    let file;
    let handlers;
    let event;

    beforeEach(() => {
        jest.clearAllMocks();
        scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'whisper-studio-test-'));
        file = path.join(scratch, 'synthetic.wav');
        fs.writeFileSync(file, Buffer.alloc(512));
        config.get.mockReturnValue(scratch);
        const sender = { send: jest.fn(), mainFrame: {} };
        event = { sender, senderFrame: sender.mainFrame };
        handlers = new IPCHandlers({ webContents: sender });
        handlers.transcriptionService.transcribeFile.mockResolvedValue({
            success: true, text: 'Synthetic decoder words', model: 'tiny', language: 'en',
            segments: [{ start: 0, end: 1, text: 'Synthetic decoder words' }], audioDurationSeconds: 30
        });
        sliceAudio.mockImplementation(async (_source, _offset, _duration, output) => {
            await fs.promises.writeFile(output, Buffer.alloc(512));
        });
    });

    test('uses GigaAM per task without forwarding Whisper prompts or translation settings', () => {
        expect(handlers._transcriptionSettings({
            model: 'gigaam-v4', language: 'en', translate: true, initialPrompt: 'Synthetic'
        })).toEqual({ model: 'gigaam-v4', language: 'auto' });
        expect(handlers._transcriptionSettings().model).toBe('base');
    });

    afterEach(() => fs.rmSync(scratch, { recursive: true, force: true }));

    function invoke(channel, ...args) {
        return ipcMain.handle.mock.calls.find(([name]) => name === channel)[1](event, ...args);
    }

    it('authorizes every selected media file and only those files', async () => {
        const second = path.join(scratch, 'video.mp4');
        const other = path.join(scratch, 'other.wav');
        for (const name of [second, other]) fs.writeFileSync(name, Buffer.alloc(512));
        dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [file, second] });
        const result = await invoke('dialog:openFile');
        expect(result.filePaths).toEqual([file, second]);
        for (const filePath of result.filePaths) {
            await expect(invoke('transcriptions:previewFile', { filePath })).resolves.toMatchObject({ success: true });
        }
        await expect(invoke('transcriptions:previewFile', { filePath: other })).rejects.toThrow('Select or drop');
    });

    it('requires an approved source and restricts a preview to 30 seconds without creating history', async () => {
        await expect(invoke('transcriptions:previewFile', { filePath: file })).rejects.toThrow('Select or drop');
        expect(invoke('dialog:authorizeDroppedFile', file)).toBe(file);
        const preview = await invoke('transcriptions:previewFile', {
            filePath: file, offsetSeconds: 5, settings: { model: 'tiny', initialPrompt: '' }
        });
        expect(preview).toMatchObject({ success: true, preview: true, offsetSeconds: 5, settings: { model: 'tiny' } });
        const [, , , clip] = sliceAudio.mock.calls[0];
        expect(sliceAudio).toHaveBeenCalledWith(fs.realpathSync(file), 5, 30, clip, expect.any(AbortSignal));
        expect(handlers.transcriptionService.transcribeFile).toHaveBeenCalledWith(clip, expect.objectContaining({
            model: 'tiny', persistSourceAudio: false, initialPrompt: ''
        }));
        expect(fs.existsSync(clip)).toBe(false);
        expect(handlers.transcriptionStoreService.list()).toEqual([]);
    });

    it('passes validated overrides to reprocessing and preserves the primary and its summary', async () => {
        const entry = await handlers.transcriptionStoreService.store('Original text', { audioFilePath: file });
        await expect(invoke('transcriptions:reprocess', { id: entry.id, settings: { signal: 'invalid' } }))
            .rejects.toThrow('Invalid transcription option');
        expect(handlers.transcriptionService.transcribeFile).not.toHaveBeenCalled();
        const { version } = await invoke('transcriptions:reprocess', { id: entry.id, settings: { model: 'tiny' } });
        expect(version).toMatchObject({ kind: 'reprocessed', text: 'Synthetic decoder words', settings: { model: 'tiny' } });
        await expect(handlers.transcriptionStoreService.get(entry.id)).resolves.toMatchObject({ text: 'Original text' });
        const edited = invoke('transcriptions:saveVersion', { id: entry.id, baseVersionId: version.id, text: 'Edited words' });
        expect(edited.version).toMatchObject({ kind: 'edited', segments: [], baseVersionId: version.id });
        const selected = invoke('transcriptions:selectVersion', { id: entry.id, versionId: edited.version.id });
        expect(selected).toMatchObject({ text: 'Edited words', entry: {
            summary: 'Synthetic summary', summaryVersionId: 'original', primaryVersionId: edited.version.id
        } });
        const reopened = await invoke('transcriptions:get', { id: entry.id });
        expect(reopened).toMatchObject({ text: 'Edited words', canReprocess: true });
        expect(reopened.versions.map(item => item.text)).toEqual(['Original text', 'Synthetic decoder words', 'Edited words']);
    });

    it('cancels a preview and cleans up its temporary clip', async () => {
        invoke('dialog:authorizeDroppedFile', file);
        let started;
        const ready = new Promise(resolve => { started = resolve; });
        handlers.transcriptionService.transcribeFile.mockImplementation((_clip, { signal }) => new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true });
            started();
        }));
        const pending = invoke('transcriptions:previewFile', { filePath: file });
        await ready;
        expect(invoke('transcription:cancel').canceled).toBe(true);
        await expect(pending).resolves.toEqual({ success: false, canceled: true });
        expect(fs.existsSync(sliceAudio.mock.calls[0][3])).toBe(false);
        expect(handlers.transcriptionStoreService.list()).toEqual([]);
    });

    it('ignores a renderer-provided history audio path and refuses to process it', async () => {
        const { entry } = await invoke('transcriptions:store', { text: 'Synthetic', metadata: { audioFilePath: file } });
        expect(entry.audioFilePath).toBe('');
        await expect(invoke('transcriptions:reprocess', { id: entry.id })).rejects.toThrow('source audio');
        expect(handlers.transcriptionService.transcribeFile).not.toHaveBeenCalled();
    });
});
