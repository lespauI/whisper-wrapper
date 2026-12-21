const IPCHandlers = require('../../src/main/ipcHandlers');
const { dialog, shell, desktopCapturer } = require('electron');
const TranscriptionService = require('../../src/services/transcriptionService');
const FileService = require('../../src/services/fileService');
const TranscriptionStoreService = require('../../src/services/transcriptionStoreService');
const config = require('../../src/config');
const fs = require('fs');

// Mock dependencies
jest.mock('electron', () => ({
    dialog: {
        showOpenDialog: jest.fn(),
        showSaveDialog: jest.fn()
    },
    shell: {
        openPath: jest.fn()
    },
    ipcMain: {
        handle: jest.fn()
    },
    desktopCapturer: {
        getSources: jest.fn()
    },
    app: {
        getPath: jest.fn().mockImplementation(name => {
            if (name === 'userData') return '/home/testuser/.config/whisper-wrapper';
            return '/home/testuser/.config';
        })
    }
}));

jest.mock('os', () => ({
    homedir: jest.fn().mockReturnValue('/home/testuser'),
    tmpdir: jest.fn().mockReturnValue('/tmp'),
    cpus: jest.fn().mockReturnValue([{ model: 'Intel Core i7' }])
}));

jest.mock('../../src/services/transcriptionService');
jest.mock('../../src/services/fileService');
jest.mock('../../src/services/transcriptionStoreService');
jest.mock('../../src/services/meetingNotesService');
jest.mock('../../src/config');
jest.mock('fs', () => ({
    writeFileSync: jest.fn(),
    readFileSync: jest.fn().mockReturnValue(JSON.stringify({ entries: [] })),
    existsSync: jest.fn().mockReturnValue(true),
    mkdirSync: jest.fn(),
    statSync: jest.fn().mockReturnValue({ isFile: () => true, size: 1024 }),
    lstatSync: jest.fn(() => {
        const error = new Error('File does not exist');
        error.code = 'ENOENT';
        throw error;
    }),
    openSync: jest.fn().mockReturnValue(7),
    fstatSync: jest.fn().mockReturnValue({ isFile: () => true, uid: typeof process.getuid === 'function' ? process.getuid() : 0 }),
    closeSync: jest.fn(),
    constants: jest.requireActual('fs').constants,
    unlinkSync: jest.fn(),
    promises: {
        writeFile: jest.fn(),
        readFile: jest.fn().mockResolvedValue(JSON.stringify({ entries: [] })),
    }
}));

jest.mock('electron-store', () => {
    return jest.fn().mockImplementation(() => ({
        get: jest.fn(),
        set: jest.fn(),
        has: jest.fn(),
        delete: jest.fn(),
        clear: jest.fn(),
        store: {}
    }));
});

describe('IPCHandlers', () => {
    let handlers;
    let mockTranscriptionService;
    let mockFileService;
    let mockTranscriptionStoreService;
    let originalConsoleError;

    beforeEach(() => {
        // Suppress console.error during tests
        originalConsoleError = console.error;
        console.error = jest.fn();
        mockTranscriptionService = {
            isAvailable: jest.fn(),
            setModel: jest.fn(),
            setLanguage: jest.fn(),
            transcribeFile: jest.fn(),
            transcribeAudio: jest.fn(),
            transcribeBuffer: jest.fn(),
            testConnection: jest.fn(),
            getAvailableModels: jest.fn(),
            updateSettings: jest.fn()
        };

        mockFileService = {
            validateFile: jest.fn(),
            copyToTemp: jest.fn(),
            getFileInfo: jest.fn(),
            cleanup: jest.fn()
        };

        mockTranscriptionStoreService = {
            store: jest.fn().mockResolvedValue(null),
            list: jest.fn().mockReturnValue([]),
            get: jest.fn(),
            update: jest.fn(),
            updateResult: jest.fn(),
            delete: jest.fn(),
            reindex: jest.fn()
        };

        TranscriptionService.mockImplementation(() => mockTranscriptionService);
        FileService.mockImplementation(() => mockFileService);
        TranscriptionStoreService.mockImplementation(() => mockTranscriptionStoreService);

        config.getSimplified.mockReturnValue({
            model: 'base',
            language: 'auto',
            threads: 4,
            translate: false
        });
        config.setSimplified.mockImplementation(() => {});

        // Mock fs operations
        fs.writeFileSync.mockImplementation(() => {});
        fs.promises.writeFile.mockResolvedValue();

        handlers = new IPCHandlers();
        jest.clearAllMocks();
    });

    afterEach(() => {
        // Restore console.error
        console.error = originalConsoleError;
    });

    describe('constructor', () => {
        it('should initialize services and setup handlers', () => {
            // Test that the handlers object was created successfully
            expect(handlers).toBeDefined();
            expect(handlers.transcriptionService).toBeDefined();
            expect(handlers.fileService).toBeDefined();
        });
    });

    describe('handleOpenFile', () => {
        it('should open file dialog and return file info', async () => {
            const mockResult = {
                canceled: false,
                filePaths: ['/path/to/audio.wav']
            };
            const mockFileInfo = {
                name: 'audio.wav',
                size: 1000000,
                type: 'audio/wav'
            };

            dialog.showOpenDialog.mockResolvedValue(mockResult);
            mockFileService.getFileInfo.mockReturnValue(mockFileInfo);

            const result = await handlers.handleOpenFile();

            expect(result).toEqual({
                canceled: false,
                filePath: '/path/to/audio.wav',
                fileInfo: mockFileInfo
            });
        });

        it('should handle canceled dialog', async () => {
            dialog.showOpenDialog.mockResolvedValue({ canceled: true });

            const result = await handlers.handleOpenFile();

            expect(result).toEqual({ canceled: true });
        });

        it('should handle dialog errors', async () => {
            dialog.showOpenDialog.mockRejectedValue(new Error('Dialog error'));

            await expect(handlers.handleOpenFile()).rejects.toThrow('Failed to open file dialog');
        });
    });

    describe('handleTranscribeFile', () => {
        let mockEvent;

        beforeEach(() => {
            mockEvent = {
                sender: {
                    send: jest.fn()
                }
            };
            mockTranscriptionService.isAvailable.mockReturnValue(true);
            mockFileService.validateFile.mockResolvedValue(true);
            mockFileService.copyToTemp.mockResolvedValue('/temp/audio.wav');
        });

        it('keeps file progress monotonic until the library has saved the result', async () => {
            mockTranscriptionService.transcribeFile.mockImplementationOnce(async (_path, { onProgress }) => {
                onProgress(40);
                onProgress(0);
                onProgress(NaN);
                onProgress(100);
                return { success: true, text: 'result' };
            });
            await handlers.handleTranscribeFile(mockEvent, '/path/to/audio.wav');
            const events = mockEvent.sender.send.mock.calls.map(([, event]) => event);
            expect(events.filter(event => event.stage).map(event => event.percentage)).toEqual([0, 40, 40, 99, 99]);
            expect(events.at(-2).stage).toBe('save');
            expect(events.at(-1).status).toBe('completed');
            expect(mockTranscriptionStoreService.store.mock.calls[0][1].settings).not.toHaveProperty('onProgress');
        });

        it('should transcribe file successfully', async () => {
            const mockResult = {
                success: true,
                text: 'Hello world',
                language: 'en',
                audioDurationSeconds: 12.5,
                processingDurationMs: 900
            };
            mockTranscriptionService.transcribeFile.mockResolvedValue(mockResult);

            const result = await handlers.handleTranscribeFile(mockEvent, '/path/to/audio.wav');

            expect(mockFileService.validateFile).toHaveBeenCalledWith('/path/to/audio.wav');
            expect(mockTranscriptionService.setModel).toHaveBeenCalledWith('base');
            expect(mockTranscriptionService.transcribeFile).toHaveBeenCalledWith('/temp/audio.wav', expect.objectContaining({ threads: 4, translate: false, useGpu: true, flashAttn: true, gpuDevice: 0 }));
            expect(result).toEqual(expect.objectContaining(mockResult));
            expect(mockTranscriptionStoreService.store).toHaveBeenCalledWith('Hello world', expect.objectContaining({
                audioDurationSeconds: 12.5,
                processingDurationMs: 900
            }));
        });

        it('persists partial results before returning their resume contract', async () => {
            const controller = new AbortController();
            const issues = [{ code: 'decoder_recovery_failed', start: 12, end: 20 }];
            mockTranscriptionService.transcribeFile.mockImplementation(async (_filePath, options) => {
                options.signal.addEventListener('abort', () => {}, { once: true });
                controller.abort();
                return {
                    success: true,
                    status: 'partial',
                    partial: true,
                    issues,
                    resumeId: 'c'.repeat(64),
                    text: 'Saved words',
                    language: 'en',
                    segments: [{ start: 0, end: 1, text: 'Saved words' }]
                };
            });
            mockTranscriptionStoreService.store.mockResolvedValue({ id: 'history-id' });
            mockTranscriptionService.finalizeTranscription = jest.fn();

            const result = await handlers.handleTranscribeFile(mockEvent, '/path/to/audio.wav', controller.signal);

            expect(result).toMatchObject({
                success: true,
                status: 'partial',
                partial: true,
                issues,
                resumeId: 'c'.repeat(64),
                historyId: 'history-id'
            });
            expect(mockTranscriptionStoreService.store).toHaveBeenCalledWith('Saved words', expect.objectContaining({
                partial: true,
                issues,
                resumeId: 'c'.repeat(64)
            }));
            expect(mockTranscriptionService.finalizeTranscription).not.toHaveBeenCalled();
        });

        it('removes checkpoints only after the completed result is stored', async () => {
            const order = [];
            mockEvent.sender.send.mockImplementation((_channel, progress) => {
                if (progress.status === 'completed') order.push('notified');
            });
            mockTranscriptionService.transcribeFile.mockResolvedValue({
                success: true,
                text: 'Complete words',
                language: 'en',
                resumeId: 'd'.repeat(64)
            });
            mockTranscriptionStoreService.store.mockImplementation(async () => {
                order.push('stored');
                return { id: 'history-id' };
            });
            mockTranscriptionService.finalizeTranscription = jest.fn(async () => order.push('finalized'));

            const result = await handlers.handleTranscribeFile(mockEvent, '/path/to/audio.wav');

            expect(order).toEqual(['stored', 'finalized', 'notified']);
            expect(result.historyId).toBe('history-id');
            expect(mockTranscriptionService.finalizeTranscription).toHaveBeenCalledWith('d'.repeat(64));
        });

        it('keeps checkpoints when another partial history entry shares the completed job id', async () => {
            const resumeId = '2'.repeat(64);
            mockTranscriptionService.transcribeFile.mockResolvedValue({
                success: true,
                text: 'Complete words',
                resumeId
            });
            mockTranscriptionStoreService.store.mockResolvedValue({ id: 'complete-history-id' });
            mockTranscriptionStoreService.list.mockReturnValue([
                { id: 'partial-history-id', resumeId, partial: true }
            ]);
            mockTranscriptionService.finalizeTranscription = jest.fn();

            await handlers.handleTranscribeFile(mockEvent, '/path/to/audio.wav');

            expect(mockTranscriptionStoreService.store).toHaveBeenCalledWith('Complete words',
                expect.objectContaining({ resumeId: null, partial: false }));
            expect(mockTranscriptionService.finalizeTranscription).not.toHaveBeenCalled();
        });

        it('keeps checkpoints when history persistence fails', async () => {
            const controller = new AbortController();
            mockTranscriptionService.transcribeFile.mockResolvedValue({
                success: true,
                text: 'Complete words',
                resumeId: 'e'.repeat(64)
            });
            mockTranscriptionStoreService.store.mockImplementation(async () => {
                controller.abort();
                throw new Error('disk full');
            });
            mockTranscriptionService.finalizeTranscription = jest.fn();

            await expect(handlers.runTranscription(mockEvent, signal =>
                handlers.handleTranscribeFile(mockEvent, '/path/to/audio.wav', signal)))
                .rejects.toThrow('Transcription failed: disk full');
            expect(mockTranscriptionService.finalizeTranscription).not.toHaveBeenCalled();
            expect(mockEvent.sender.send.mock.calls.some(([, progress]) => progress.status === 'completed')).toBe(false);
        });

        it('should throw error when whisper not available', async () => {
            mockTranscriptionService.isAvailable.mockReturnValue(false);

            await expect(handlers.handleTranscribeFile(mockEvent, '/path/to/audio.wav'))
                .rejects.toThrow('Local Whisper is not available');
        });

        it('should handle file validation errors', async () => {
            mockFileService.validateFile.mockRejectedValue(new Error('Invalid file'));

            await expect(handlers.handleTranscribeFile(mockEvent, '/path/to/audio.wav'))
                .rejects.toThrow('Invalid file');
        });

        it('should handle transcription errors', async () => {
            mockTranscriptionService.transcribeFile.mockRejectedValue(new Error('Transcription failed'));

            await expect(handlers.handleTranscribeFile(mockEvent, '/path/to/audio.wav'))
                .rejects.toThrow('Transcription failed');
        });

        it('should configure transcription service with current settings', async () => {
            config.getSimplified.mockReturnValue({
                model: 'small',
                language: 'es',
                threads: 8,
                translate: true
            });

            mockTranscriptionService.transcribeFile.mockResolvedValue({
                success: true,
                text: 'Hola mundo'
            });

            await handlers.handleTranscribeFile(mockEvent, '/path/to/audio.wav');

            expect(mockTranscriptionService.setModel).toHaveBeenCalledWith('small');
            expect(mockTranscriptionService.setLanguage).toHaveBeenCalledWith('es');
        });
    });

    describe('handleTranscribeAudio', () => {
        let mockEvent;

        beforeEach(() => {
            mockEvent = {
                sender: {
                    send: jest.fn()
                }
            };
            mockTranscriptionService.isAvailable.mockReturnValue(true);
        });

        it('should transcribe audio data successfully', async () => {
            const audioData = Buffer.from('audio data');
            const mockResult = {
                success: true,
                text: 'Hello world',
                language: 'en'
            };
            mockTranscriptionService.transcribeBuffer.mockResolvedValue(mockResult);

            const result = await handlers.handleTranscribeAudio(mockEvent, audioData);

            expect(mockTranscriptionService.transcribeBuffer).toHaveBeenCalledWith(audioData, expect.objectContaining({ threads: 4, translate: false, useGpu: true, flashAttn: true, gpuDevice: 0 }));
            expect(result).toEqual(expect.objectContaining(mockResult));
        });

        it('should throw error when whisper not available', async () => {
            mockTranscriptionService.isAvailable.mockReturnValue(false);
            const audioData = Buffer.from('audio data');

            await expect(handlers.handleTranscribeAudio(mockEvent, audioData))
                .rejects.toThrow('Local Whisper is not available');
        });

        it('should auto-store final transcriptions by default', async () => {
            const audioData = Buffer.from('audio data');
            mockTranscriptionService.transcribeBuffer.mockResolvedValue({
                success: true,
                text: 'Hello world',
                language: 'en'
            });

            await handlers.handleTranscribeAudio(mockEvent, audioData);

            expect(handlers.transcriptionStoreService.store).toHaveBeenCalledTimes(1);
        });

        it('should not store ongoing chunks when skipStore is true', async () => {
            const audioData = Buffer.from('audio data');
            mockTranscriptionService.transcribeBuffer.mockResolvedValue({
                success: true,
                text: 'partial chunk',
                language: 'en'
            });

            await handlers.handleTranscribeAudio(mockEvent, audioData, null, { skipStore: true });

            expect(handlers.transcriptionStoreService.store).not.toHaveBeenCalled();
            expect(mockTranscriptionService.transcribeBuffer).toHaveBeenCalledWith(audioData,
                expect.objectContaining({ persistSourceAudio: false }));
        });

        it('stores duration units and finalizes checkpoints after saving complete recordings', async () => {
            const order = [];
            const resumeId = 'f'.repeat(64);
            mockTranscriptionService.transcribeBuffer.mockResolvedValue({
                success: true,
                text: 'Recorded words',
                language: 'en',
                resumeId,
                audioDurationSeconds: 86.25,
                processingDurationMs: 12000
            });
            mockTranscriptionStoreService.store.mockImplementation(async (_text, metadata) => {
                order.push('stored');
                expect(metadata).toMatchObject({ audioDurationSeconds: 86.25, processingDurationMs: 12000 });
                return { id: 'recording-history-id' };
            });
            mockTranscriptionService.finalizeTranscription = jest.fn(async () => order.push('finalized'));

            const result = await handlers.handleTranscribeAudio(mockEvent, Buffer.from('audio data'));

            expect(order).toEqual(['stored', 'finalized']);
            expect(result).toMatchObject({
                historyId: 'recording-history-id',
                audioDurationSeconds: 86.25,
                processingDurationMs: 12000
            });
            expect(mockTranscriptionService.finalizeTranscription).toHaveBeenCalledWith(resumeId);
        });

        it('keeps completed recording checkpoints while another partial history entry references them', async () => {
            const resumeId = '3'.repeat(64);
            mockTranscriptionService.transcribeBuffer.mockResolvedValue({
                success: true,
                text: 'Recorded words',
                resumeId
            });
            mockTranscriptionStoreService.store.mockResolvedValue({ id: 'complete-recording-id' });
            mockTranscriptionStoreService.list.mockReturnValue([
                { id: 'partial-recording-id', resumeId, partial: true }
            ]);
            mockTranscriptionService.finalizeTranscription = jest.fn();

            await handlers.handleTranscribeAudio(mockEvent, Buffer.from('audio data'));

            expect(mockTranscriptionStoreService.store).toHaveBeenCalledWith('Recorded words',
                expect.objectContaining({ resumeId: null, partial: false }));
            expect(mockTranscriptionService.finalizeTranscription).not.toHaveBeenCalled();
        });

        it('returns and stores a partial microphone result after cancellation', async () => {
            const controller = new AbortController();
            const resumeId = '6'.repeat(64);
            mockTranscriptionService.transcribeBuffer.mockImplementation(async () => {
                controller.abort();
                return {
                    success: true,
                    status: 'partial',
                    partial: true,
                    issues: [{ code: 'canceled', start: 240, end: 480 }],
                    resumeId,
                    text: 'Saved microphone words',
                    language: 'en'
                };
            });
            mockTranscriptionStoreService.store.mockResolvedValue({ id: 'microphone-history-id' });
            mockTranscriptionService.finalizeTranscription = jest.fn();

            const result = await handlers.handleTranscribeAudio(mockEvent, Buffer.from('audio data'), null, {},
                controller.signal);

            expect(result).toMatchObject({
                success: true,
                partial: true,
                resumeId,
                historyId: 'microphone-history-id',
                text: 'Saved microphone words'
            });
            expect(mockTranscriptionStoreService.store).toHaveBeenCalledWith('Saved microphone words',
                expect.objectContaining({ partial: true, resumeId }));
            expect(mockTranscriptionService.finalizeTranscription).not.toHaveBeenCalled();
        });
    });

    describe('handleResumeTranscription', () => {
        it('updates partial history before removing a completed job', async () => {
            const order = [];
            const resumeId = '9'.repeat(64);
            mockTranscriptionStoreService.list.mockReturnValue([{ id: 'history-id', resumeId, partial: true }]);
            mockTranscriptionService.resumeTranscription = jest.fn().mockResolvedValue({
                success: true,
                status: 'complete',
                partial: false,
                issues: [],
                resumeId,
                text: 'All recovered words',
                language: 'en',
                segments: []
            });
            mockTranscriptionStoreService.updateResult.mockImplementation(async (id, text, metadata) => {
                order.push('stored');
                expect(id).toBe('history-id');
                expect(text).toBe('All recovered words');
                expect(metadata.status).toBe('complete');
                expect(metadata.resumeId).toBeNull();
                return { id };
            });
            mockTranscriptionService.finalizeTranscription = jest.fn(async () => order.push('cleaned'));
            const event = { sender: { send: jest.fn() } };

            const result = await handlers.handleResumeTranscription(event, 'history-id', new AbortController().signal);

            expect(order).toEqual(['stored', 'cleaned']);
            expect(result).toMatchObject({ success: true, partial: false, historyId: 'history-id' });
        });

        it('keeps the resumable job when cancellation returns another partial result', async () => {
            const resumeId = '8'.repeat(64);
            mockTranscriptionStoreService.list.mockReturnValue([{ id: 'history-id', resumeId, partial: true }]);
            mockTranscriptionService.resumeTranscription = jest.fn().mockResolvedValue({
                success: true, status: 'partial', partial: true, resumeId, text: 'Recovered part', issues: []
            });
            mockTranscriptionStoreService.updateResult.mockResolvedValue({ id: 'history-id' });
            mockTranscriptionService.finalizeTranscription = jest.fn();

            const result = await handlers.handleResumeTranscription({ sender: { send: jest.fn() } }, 'history-id',
                new AbortController().signal);

            expect(result).toMatchObject({ success: true, partial: true, resumeId });
            expect(mockTranscriptionService.finalizeTranscription).not.toHaveBeenCalled();
        });

        it('resumes the selected history entry when multiple entries share a resume id', async () => {
            const resumeId = '4'.repeat(64);
            const entries = [
                { id: 'history-a', resumeId, partial: true },
                { id: 'history-b', resumeId, partial: true }
            ];
            mockTranscriptionStoreService.list.mockReturnValue(entries);
            mockTranscriptionService.resumeTranscription = jest.fn().mockResolvedValue({
                success: true, status: 'complete', partial: false, resumeId,
                text: 'Recovered words', issues: []
            });
            mockTranscriptionStoreService.updateResult.mockImplementation(async (id, text, metadata) => {
                const entry = entries.find(item => item.id === id);
                Object.assign(entry, metadata);
                return entry;
            });
            mockTranscriptionService.finalizeTranscription = jest.fn();

            const result = await handlers.handleResumeTranscription({ sender: { send: jest.fn() } }, 'history-b',
                new AbortController().signal);

            expect(result).toMatchObject({ success: true, partial: false, resumeId: null });
            expect(mockTranscriptionStoreService.updateResult).toHaveBeenCalledWith('history-b',
                'Recovered words', expect.objectContaining({ resumeId: null }));
            expect(mockTranscriptionService.resumeTranscription).toHaveBeenCalledWith(resumeId,
                expect.objectContaining({ signal: expect.anything() }));
            expect(entries[0]).toMatchObject({ id: 'history-a', partial: true, resumeId });
            expect(entries[1]).toMatchObject({ id: 'history-b', partial: false, resumeId: null });
            expect(mockTranscriptionService.finalizeTranscription).not.toHaveBeenCalled();
        });
    });

    describe('handleTranscriptionsDelete', () => {
        it('removes the linked resumable job after deleting its history entry', async () => {
            const order = [];
            mockTranscriptionStoreService.get.mockResolvedValue({ entry: { resumeId: '7'.repeat(64) }, text: '' });
            mockTranscriptionStoreService.delete.mockImplementation(async () => {
                order.push('deleted');
                return true;
            });
            mockTranscriptionService.finalizeTranscription = jest.fn(async () => order.push('cleaned'));

            const result = await handlers.handleTranscriptionsDelete({}, { id: 'history-id' });

            expect(order).toEqual(['deleted', 'cleaned']);
            expect(result).toEqual({ success: true });
        });

        it('keeps the resumable job when another history entry still references it', async () => {
            const resumeId = '5'.repeat(64);
            mockTranscriptionStoreService.get.mockResolvedValue({ entry: { resumeId }, text: '' });
            mockTranscriptionStoreService.delete.mockResolvedValue(true);
            mockTranscriptionStoreService.list.mockReturnValue([
                { id: 'other-history-id', resumeId, partial: true }
            ]);
            mockTranscriptionService.finalizeTranscription = jest.fn();

            const result = await handlers.handleTranscriptionsDelete({}, { id: 'deleted-history-id' });

            expect(result).toEqual({ success: true });
            expect(mockTranscriptionService.finalizeTranscription).not.toHaveBeenCalled();
        });
    });

    it('saves and restores only supported capture modes', async () => {
        config.get = jest.fn(key => key === 'recording.captureMode' ? 'both' : undefined);
        config.set = jest.fn();
        await handlers.handleSetConfig(null, { recording: { captureMode: 'both' } });
        expect(config.set).toHaveBeenCalledWith('recording.captureMode', 'both');
        expect((await handlers.handleGetConfig()).recording.captureMode).toBe('both');
        await expect(handlers.handleSetConfig(null, { recording: { captureMode: 'bad' } })).rejects.toThrow('Invalid capture mode');
        expect(config.set).toHaveBeenCalledTimes(1);
    });

    describe('handleGetConfig', () => {
        it('should return simplified configuration', async () => {
            const mockConfig = {
                model: 'base',
                language: 'auto',
                threads: 4,
                translate: false
            };
            config.getSimplified.mockReturnValue(mockConfig);

            const result = await handlers.handleGetConfig();

            expect(result).toMatchObject(mockConfig);
        });
    });

    describe('handleSetConfig', () => {
        it('accepts only installed GigaAM without checking the Whisper download catalog', async () => {
            const gigaam = require('../../src/services/gigaamService');
            const installed = jest.spyOn(gigaam, 'isInstalled').mockReturnValue(false);
            const settings = { model: 'gigaam-v4' };
            try {
                await expect(handlers.handleSetConfig({}, settings)).rejects.toThrow('setup-gigaam');
                expect(config.setSimplified).not.toHaveBeenCalled();
                installed.mockReturnValue(true);
                await expect(handlers.handleSetConfig({}, settings)).resolves.toEqual({ success: true });
                expect(config.setSimplified).toHaveBeenCalledWith(settings);
                expect(mockTranscriptionService.updateSettings).toHaveBeenCalledWith(settings);
                expect(mockTranscriptionService.testConnection).not.toHaveBeenCalled();
            } finally {
                installed.mockRestore();
            }
        });

        it('should set simplified configuration when model exists locally', async () => {
            const newConfig = {
                model: 'small',
                language: 'en',
                threads: 8,
                translate: true
            };

            // Mock the test connection and available models
            mockTranscriptionService.testConnection.mockResolvedValue({ success: true });
            mockTranscriptionService.getAvailableModels.mockReturnValue([
                { name: 'small' },
                { name: 'base' }
            ]);

            const result = await handlers.handleSetConfig(null, newConfig);

            expect(config.setSimplified).toHaveBeenCalledWith(newConfig);
            expect(mockTranscriptionService.updateSettings).toHaveBeenCalledWith(newConfig);
            expect(result).toEqual({ success: true });
        });

        it('should return needsDownload when model is valid but not available locally', async () => {
            const newConfig = {
                model: 'tiny',
                language: 'en',
                threads: 4,
                translate: false
            };

            // Mock test connection success but model not available locally
            mockTranscriptionService.testConnection.mockResolvedValue({ success: true });
            mockTranscriptionService.getAvailableModels.mockReturnValue([
                { name: 'base' },
                { name: 'small' }
            ]);

            const result = await handlers.handleSetConfig(null, newConfig);

            expect(result).toEqual({
                success: false,
                needsDownload: true,
                modelName: 'tiny',
                message: "Model 'tiny' needs to be downloaded before use."
            });
            expect(config.setSimplified).not.toHaveBeenCalled();
            expect(mockTranscriptionService.updateSettings).not.toHaveBeenCalled();
        });

        it('should throw error for invalid model name', async () => {
            const newConfig = {
                model: 'invalid-model',
                language: 'en',
                threads: 4,
                translate: false
            };

            // Mock test connection success but model not available locally
            mockTranscriptionService.testConnection.mockResolvedValue({ success: true });
            mockTranscriptionService.getAvailableModels.mockReturnValue([
                { name: 'base' },
                { name: 'small' }
            ]);

            await expect(handlers.handleSetConfig(null, newConfig))
                .rejects.toThrow('Unknown model \'invalid-model\'. Valid models: tiny, tiny.en, base, base.en, small, small.en, medium, medium.en, large, turbo');
        });

        it('should handle configuration errors', async () => {
            const newConfig = {
                model: 'base',
                language: 'en',
                threads: 4,
                translate: false
            };

            mockTranscriptionService.testConnection.mockResolvedValue({ success: true });
            mockTranscriptionService.getAvailableModels.mockReturnValue([
                { name: 'base' }
            ]);

            config.setSimplified.mockImplementation(() => {
                throw new Error('Config error');
            });

            await expect(handlers.handleSetConfig(null, newConfig))
                .rejects.toThrow('Failed to save configuration');
        });

        it('should handle transcription service test failure', async () => {
            const newConfig = {
                model: 'base',
                language: 'en',
                threads: 4,
                translate: false
            };

            mockTranscriptionService.testConnection.mockResolvedValue({ 
                success: false, 
                error: 'Service unavailable' 
            });

            await expect(handlers.handleSetConfig(null, newConfig))
                .rejects.toThrow('Failed to save configuration');
        });
    });

    describe('handleTestWhisper', () => {
        it('should test whisper connection successfully', async () => {
            const mockResult = {
                success: true,
                details: {
                    availableModels: [
                        { name: 'base', size: '141 MB' }
                    ]
                }
            };
            mockTranscriptionService.testConnection.mockResolvedValue(mockResult);

            const result = await handlers.handleTestWhisper();

            expect(result).toBe(mockResult);
        });

        it('should handle test errors', async () => {
            mockTranscriptionService.testConnection.mockRejectedValue(new Error('Test failed'));

            const result = await handlers.handleTestWhisper();

            expect(result).toEqual({
                success: false,
                message: 'Test failed: Test failed'
            });
        });
    });

    describe('handleOpenProjectDirectory', () => {
        it('should open project directory successfully', async () => {
            shell.openPath.mockResolvedValue('');

            const result = await handlers.handleOpenProjectDirectory();

            expect(shell.openPath).toHaveBeenCalledWith(process.cwd());
            expect(result).toEqual({ success: true });
        });

        it('should handle open directory errors', async () => {
            shell.openPath.mockRejectedValue(new Error('Open failed'));

            await expect(handlers.handleOpenProjectDirectory())
                .rejects.toThrow('Failed to open project directory');
        });
    });

    describe('handleSaveFile', () => {
        it('should save text file successfully', async () => {
            const mockResult = {
                canceled: false,
                filePath: '/path/to/save.txt'
            };
            dialog.showSaveDialog.mockResolvedValue(mockResult);

            const result = await handlers.handleSaveFile(null, 'Hello world', 'transcription.txt');

            expect(dialog.showSaveDialog).toHaveBeenCalledWith({
                title: 'Save Transcription',
                defaultPath: 'transcription.txt',
                filters: expect.arrayContaining([
                    { name: 'Text Files', extensions: ['txt'] }
                ])
            });
            expect(result).toEqual(mockResult);
        });

        it('should save audio file successfully', async () => {
            const mockResult = {
                canceled: false,
                filePath: '/path/to/save.wav'
            };
            dialog.showSaveDialog.mockResolvedValue(mockResult);
            const audioData = Buffer.from('audio data');

            const result = await handlers.handleSaveFile(null, audioData, 'recording.wav');

            expect(dialog.showSaveDialog).toHaveBeenCalledWith({
                title: 'Save Recording',
                defaultPath: 'recording.wav',
                filters: expect.arrayContaining([
                    { name: 'Audio Files', extensions: ['wav', 'webm', 'mp3', 'm4a'] }
                ])
            });
        });

        it('should handle canceled save dialog', async () => {
            dialog.showSaveDialog.mockResolvedValue({ canceled: true });

            const result = await handlers.handleSaveFile(null, 'content', 'file.txt');

            expect(result).toEqual({ canceled: true });
        });
    });

    describe('handleTranscriptionsUpdate', () => {
        it('returns success with updated entry when valid id and changes are provided', async () => {
            const mockEntry = { id: 'abc-123', title: 'New Title', labels: [] };
            mockTranscriptionStoreService.update.mockResolvedValue(mockEntry);

            const result = await handlers.handleTranscriptionsUpdate(null, { id: 'abc-123', changes: { title: 'New Title' } });

            expect(mockTranscriptionStoreService.update).toHaveBeenCalledWith('abc-123', { title: 'New Title' });
            expect(result).toEqual({ success: true, entry: mockEntry });
        });

        it('updates labels when provided', async () => {
            const mockEntry = { id: 'abc-123', title: 'T', labels: ['a', 'b'] };
            mockTranscriptionStoreService.update.mockResolvedValue(mockEntry);

            const result = await handlers.handleTranscriptionsUpdate(null, { id: 'abc-123', changes: { labels: ['a', 'b'] } });

            expect(mockTranscriptionStoreService.update).toHaveBeenCalledWith('abc-123', { labels: ['a', 'b'] });
            expect(result.success).toBe(true);
        });

        it('strips unknown keys from changes (whitelist enforcement)', async () => {
            const mockEntry = { id: 'abc-123', title: 'T', labels: [] };
            mockTranscriptionStoreService.update.mockResolvedValue(mockEntry);

            await handlers.handleTranscriptionsUpdate(null, {
                id: 'abc-123',
                changes: { title: 'Safe', malicious: 'payload', __proto__: 'bad' }
            });

            expect(mockTranscriptionStoreService.update).toHaveBeenCalledWith('abc-123', { title: 'Safe' });
        });

        it('returns error when id is missing', async () => {
            const result = await handlers.handleTranscriptionsUpdate(null, { changes: { title: 'X' } });

            expect(result).toEqual({ success: false, error: 'Invalid id' });
            expect(mockTranscriptionStoreService.update).not.toHaveBeenCalled();
        });

        it('returns error when id is not a string', async () => {
            const result = await handlers.handleTranscriptionsUpdate(null, { id: 42, changes: { title: 'X' } });

            expect(result).toEqual({ success: false, error: 'Invalid id' });
        });

        it('returns error when changes is missing', async () => {
            const result = await handlers.handleTranscriptionsUpdate(null, { id: 'abc-123' });

            expect(result).toEqual({ success: false, error: 'Invalid changes' });
        });

        it('returns not-found error when service returns null', async () => {
            mockTranscriptionStoreService.update.mockResolvedValue(null);

            const result = await handlers.handleTranscriptionsUpdate(null, { id: 'abc-123', changes: { title: 'X' } });

            expect(result).toEqual({ success: false, error: 'Not found' });
        });

        it('returns error when service throws', async () => {
            mockTranscriptionStoreService.update.mockRejectedValue(new Error('disk full'));

            const result = await handlers.handleTranscriptionsUpdate(null, { id: 'abc-123', changes: { title: 'X' } });

            expect(result).toEqual({ success: false, error: 'disk full' });
        });
    });

    describe('error handling', () => {
        let mockEvent;

        beforeEach(() => {
            mockEvent = {
                sender: {
                    send: jest.fn()
                }
            };
        });

        it('should wrap transcription errors with descriptive messages', async () => {
            mockTranscriptionService.isAvailable.mockReturnValue(true);
            mockFileService.validateFile.mockResolvedValue(true);
            mockFileService.copyToTemp.mockResolvedValue('/temp/audio.wav');
            mockTranscriptionService.transcribeFile.mockRejectedValue(new Error('Original error'));

            await expect(handlers.handleTranscribeFile(mockEvent, '/path/to/audio.wav'))
                .rejects.toThrow('Transcription failed: Original error');
        });

        it('should handle missing file paths', async () => {
            await expect(handlers.handleTranscribeFile(mockEvent, null))
                .rejects.toThrow();
        });
    });

    describe('handleGetAudioSources', () => {
        const mockSources = [
            {
                id: 'screen:0',
                name: 'Entire Screen',
                thumbnail: { toDataURL: jest.fn().mockReturnValue('data:image/png;base64,abc') }
            },
            {
                id: 'window:1',
                name: 'My App',
                thumbnail: { toDataURL: jest.fn().mockReturnValue('data:image/png;base64,xyz') }
            }
        ];

        it('should return sources and platform info on success', async () => {
            desktopCapturer.getSources.mockResolvedValue(mockSources);

            const result = await handlers.handleGetAudioSources();

            expect(result.success).toBe(true);
            expect(result.platform).toBe(process.platform);
            expect(result.sources).toHaveLength(2);
            expect(result.sources[0]).toEqual({
                id: 'screen:0',
                name: 'Entire Screen'
            });
            expect(result.sources[1]).toEqual({
                id: 'window:1',
                name: 'My App'
            });
            expect(result.systemAudioSupported).toBeDefined();
        });

        it('should not include thumbnail data in serialized sources', async () => {
            desktopCapturer.getSources.mockResolvedValue(mockSources);

            const result = await handlers.handleGetAudioSources();

            expect(result.sources[0].thumbnail).toBeUndefined();
            expect(result.sources[1].thumbnail).toBeUndefined();
        });

        it('should indicate systemAudioSupported for darwin, win32, linux', async () => {
            desktopCapturer.getSources.mockResolvedValue([]);

            const result = await handlers.handleGetAudioSources();

            const supported = ['darwin', 'win32', 'linux'].includes(process.platform);
            expect(result.systemAudioSupported).toBe(supported);
        });

        it('should handle sources with extra fields gracefully — only id and name are returned', async () => {
            desktopCapturer.getSources.mockResolvedValue([
                { id: 'screen:0', name: 'Entire Screen', thumbnail: null, appIcon: null }
            ]);

            const result = await handlers.handleGetAudioSources();

            expect(result.success).toBe(true);
            expect(Object.keys(result.sources[0])).toEqual(['id', 'name']);
        });

        it('should return empty sources array when desktopCapturer returns empty list', async () => {
            desktopCapturer.getSources.mockResolvedValue([]);

            const result = await handlers.handleGetAudioSources();

            expect(result.success).toBe(true);
            expect(result.sources).toHaveLength(0);
        });

        it('should pass correct types filter to desktopCapturer', async () => {
            desktopCapturer.getSources.mockResolvedValue([]);

            await handlers.handleGetAudioSources();

            expect(desktopCapturer.getSources).toHaveBeenCalledWith({
                types: ['screen', 'window']
            });
        });

        it('should include platform in both success and error responses', async () => {
            desktopCapturer.getSources.mockResolvedValue(mockSources);
            const result = await handlers.handleGetAudioSources();
            expect(result.platform).toBe(process.platform);

            desktopCapturer.getSources.mockRejectedValue(new Error('fail'));
            const errorResult = await handlers.handleGetAudioSources();
            expect(errorResult.platform).toBe(process.platform);
        });

        it('should return failure result when desktopCapturer throws', async () => {
            desktopCapturer.getSources.mockRejectedValue(new Error('Permission denied'));

            const result = await handlers.handleGetAudioSources();

            expect(result.success).toBe(false);
            expect(result.sources).toEqual([]);
            expect(result.systemAudioSupported).toBe(false);
            expect(result.error).toBe('Permission denied');
        });
    });

    describe('handleDetectGpuBackend', () => {
        it('should return valid suggested backend on success', async () => {
            const result = await handlers.handleDetectGpuBackend();

            expect(result.success).toBe(true);
            expect(result).toHaveProperty('platform');
            expect(result).toHaveProperty('expectedBackend');
            expect(result).toHaveProperty('gpuLikely');
        });

        it('should return cpu fallback when detection throws', async () => {
            const localWhisperModule = require('../../src/services/localWhisperService');
            const originalDetect = localWhisperModule.LocalWhisperService.detectGpuInfo;
            localWhisperModule.LocalWhisperService.detectGpuInfo = () => {
                throw new Error('Detection error');
            };

            const result = await handlers.handleDetectGpuBackend();

            expect(result.success).toBe(false);
            expect(result.gpuLikely).toBe(false);
            expect(result.expectedBackend).toBe('cpu');
            expect(result.message).toContain('Detection error');

            localWhisperModule.LocalWhisperService.detectGpuInfo = originalDetect;
        });
    });

    describe('handleAudioReadFile', () => {
        const mockEvent = {};

        beforeEach(() => {
            fs.existsSync.mockReturnValue(true);
            fs.statSync.mockReturnValue({ isFile: () => true, size: 1024 });
            fs.readFileSync.mockReturnValue(Buffer.from('fake audio data'));
        });

        it('returns error for null path', async () => {
            const result = await handlers.handleAudioReadFile(mockEvent, null);
            expect(result.success).toBe(false);
            expect(result.error).toBe('Invalid file path');
        });

        it('returns error for non-string path', async () => {
            const result = await handlers.handleAudioReadFile(mockEvent, 12345);
            expect(result.success).toBe(false);
            expect(result.error).toBe('Invalid file path');
        });

        it('returns error for path outside allowed directories', async () => {
            const result = await handlers.handleAudioReadFile(mockEvent, '/etc/passwd');
            expect(result.success).toBe(false);
            expect(result.error).toBe('Access denied: file path is outside allowed directories');
        });

        it('returns error for path traversal attempt via home directory prefix', async () => {
            const result = await handlers.handleAudioReadFile(mockEvent, '/home/testusermalicious/audio.wav');
            expect(result.success).toBe(false);
            expect(result.error).toBe('Access denied: file path is outside allowed directories');
        });

        it('returns error for path traversal using ..', async () => {
            const result = await handlers.handleAudioReadFile(mockEvent, '/home/testuser/../etc/passwd');
            expect(result.success).toBe(false);
            expect(result.error).toBe('Access denied: file path is outside allowed directories');
        });

        it('returns error for system path outside home or userData', async () => {
            const result = await handlers.handleAudioReadFile(mockEvent, '/var/secret.wav');
            expect(result.success).toBe(false);
            expect(result.error).toBe('Access denied: file path is outside allowed directories');
        });

        it('returns error when file does not exist', async () => {
            fs.existsSync.mockReturnValue(false);
            const result = await handlers.handleAudioReadFile(mockEvent, '/home/testuser/audio.wav');
            expect(result.success).toBe(false);
            expect(result.error).toBe('File not found');
        });

        it('returns error when path is not a file', async () => {
            fs.statSync.mockReturnValue({ isFile: () => false, size: 0 });
            const result = await handlers.handleAudioReadFile(mockEvent, '/home/testuser/somedir');
            expect(result.success).toBe(false);
            expect(result.error).toBe('Path is not a file');
        });

        it('returns error when file is too large', async () => {
            fs.statSync.mockReturnValue({ isFile: () => true, size: 400 * 1024 * 1024 });
            const result = await handlers.handleAudioReadFile(mockEvent, '/home/testuser/huge.wav');
            expect(result.success).toBe(false);
            expect(result.error).toContain('File too large');
        });

        it('returns success with data URL for a wav file under home directory', async () => {
            const result = await handlers.handleAudioReadFile(mockEvent, '/home/testuser/audio.wav');
            expect(result.success).toBe(true);
            expect(result.dataUrl).toMatch(/^data:audio\/wav;base64,/);
        });

        it('returns success for a file under userData directory', async () => {
            const result = await handlers.handleAudioReadFile(mockEvent, '/home/testuser/.config/whisper-wrapper/recordings/audio.wav');
            expect(result.success).toBe(true);
            expect(result.dataUrl).toMatch(/^data:audio\/wav;base64,/);
        });

        it('returns success with correct mime type for mp3', async () => {
            const result = await handlers.handleAudioReadFile(mockEvent, '/home/testuser/audio.mp3');
            expect(result.success).toBe(true);
            expect(result.dataUrl).toMatch(/^data:audio\/mpeg;base64,/);
        });

        it('returns success with correct mime type for m4a', async () => {
            const result = await handlers.handleAudioReadFile(mockEvent, '/home/testuser/audio.m4a');
            expect(result.success).toBe(true);
            expect(result.dataUrl).toMatch(/^data:audio\/mp4;base64,/);
        });

        it('falls back to audio/mpeg for unknown extension', async () => {
            const result = await handlers.handleAudioReadFile(mockEvent, '/home/testuser/audio.xyz');
            expect(result.success).toBe(true);
            expect(result.dataUrl).toMatch(/^data:audio\/mpeg;base64,/);
        });

        it('returns error when readFileSync throws', async () => {
            fs.readFileSync.mockImplementationOnce(() => { throw new Error('Permission denied'); });
            const result = await handlers.handleAudioReadFile(mockEvent, '/home/testuser/audio.wav');
            expect(result.success).toBe(false);
            expect(result.error).toBe('Permission denied');
        });
    });

    describe('handleTranscriptionsRegenerateMeta', () => {
        beforeEach(() => {
            mockTranscriptionStoreService.regenerateMeta = jest.fn();
        });

        it('returns success when meta regeneration succeeds', async () => {
            const mockEntry = { id: 'abc-123', title: 'New Title', summary: 'New summary', labels: ['a'], metaStatus: 'success', metaError: '' };
            mockTranscriptionStoreService.regenerateMeta.mockResolvedValue(mockEntry);

            const result = await handlers.handleTranscriptionsRegenerateMeta(null, { id: 'abc-123' });

            expect(mockTranscriptionStoreService.regenerateMeta).toHaveBeenCalledWith('abc-123');
            expect(result).toEqual({ success: true, entry: mockEntry });
        });

        it('returns success false when meta regeneration fails (metaStatus=failed)', async () => {
            const mockEntry = { id: 'abc-123', metaStatus: 'failed', metaError: 'Request failed with status code 404' };
            mockTranscriptionStoreService.regenerateMeta.mockResolvedValue(mockEntry);

            const result = await handlers.handleTranscriptionsRegenerateMeta(null, { id: 'abc-123' });

            expect(result).toEqual({ success: false, entry: mockEntry });
        });

        it('returns not-found error when service returns null', async () => {
            mockTranscriptionStoreService.regenerateMeta.mockResolvedValue(null);

            const result = await handlers.handleTranscriptionsRegenerateMeta(null, { id: 'non-existent' });

            expect(result).toEqual({ success: false, error: 'Not found' });
        });

        it('returns error for missing id', async () => {
            const result = await handlers.handleTranscriptionsRegenerateMeta(null, {});

            expect(result).toEqual({ success: false, error: 'Invalid id' });
            expect(mockTranscriptionStoreService.regenerateMeta).not.toHaveBeenCalled();
        });

        it('returns error for non-string id', async () => {
            const result = await handlers.handleTranscriptionsRegenerateMeta(null, { id: 42 });

            expect(result).toEqual({ success: false, error: 'Invalid id' });
            expect(mockTranscriptionStoreService.regenerateMeta).not.toHaveBeenCalled();
        });

        it('returns error when service throws', async () => {
            mockTranscriptionStoreService.regenerateMeta.mockRejectedValue(new Error('disk failure'));

            const result = await handlers.handleTranscriptionsRegenerateMeta(null, { id: 'abc-123' });

            expect(result).toEqual({ success: false, error: 'disk failure' });
        });
    });

    describe('handleTranscriptionsStore', () => {
        it('returns entry with metaStatus and metaError on success', async () => {
            const mockEntry = { id: 'new-1', title: 'AI Title', metaStatus: 'success', metaError: '' };
            mockTranscriptionStoreService.store.mockResolvedValue(mockEntry);

            const result = await handlers.handleTranscriptionsStore(null, { text: 'Hello', metadata: { sourceFile: 'a.wav' } });

            expect(mockTranscriptionStoreService.store).toHaveBeenCalledWith('Hello', { sourceFile: 'a.wav' });
            expect(result).toEqual({ success: true, entry: mockEntry });
        });

        it('returns entry with metaStatus failed when meta generation fails', async () => {
            const mockEntry = { id: 'new-2', title: 'Transcription 1/1/2026', metaStatus: 'failed', metaError: 'Request failed with status code 404' };
            mockTranscriptionStoreService.store.mockResolvedValue(mockEntry);

            const result = await handlers.handleTranscriptionsStore(null, { text: 'Hello', metadata: {} });

            expect(result).toEqual({ success: true, entry: mockEntry });
            expect(result.entry.metaStatus).toBe('failed');
            expect(result.entry.metaError).toBeTruthy();
        });

        it('returns error when store throws', async () => {
            mockTranscriptionStoreService.store.mockRejectedValue(new Error('write error'));

            const result = await handlers.handleTranscriptionsStore(null, { text: 'Hello', metadata: {} });

            expect(result).toEqual({ success: false, error: 'write error' });
        });
    });
});

describe('transcription cancellation ownership', () => {
    let handlers;
    let event;

    beforeEach(() => {
        handlers = Object.create(IPCHandlers.prototype);
        handlers.activeTranscriptions = new Map();
        event = { sender: { send: jest.fn() } };
    });

    test('aborts only the requesting renderer and allows the next transcription', async () => {
        let signal;
        const task = handlers.runTranscription(event, currentSignal => {
            signal = currentSignal;
            return new Promise((resolve, reject) => {
                signal.addEventListener('abort', () => reject(new Error('Process stopped')), { once: true });
            });
        });
        expect(handlers.handleCancelTranscription({ sender: {} }).canceled).toBe(false);
        expect(signal.aborted).toBe(false);
        expect(handlers.handleCancelTranscription(event).canceled).toBe(true);
        await expect(task).resolves.toEqual({ success: false, canceled: true });
        expect(handlers.activeTranscriptions.size).toBe(0);
        await expect(handlers.runTranscription(event, async () => ({ success: true })))
            .resolves.toEqual({ success: true });
    });

    test('queues overlapping transcription instead of discarding it', async () => {
        let finish;
        const first = handlers.runTranscription(event, () => new Promise(resolve => { finish = resolve; }));
        const overlapping = jest.fn().mockResolvedValue({ success: true, text: 'Background speech' });
        const second = handlers.runTranscription(event, overlapping);
        expect(overlapping).not.toHaveBeenCalled();
        finish({ success: true });
        await first;
        await expect(second).resolves.toEqual({ success: true, text: 'Background speech' });
        expect(overlapping).toHaveBeenCalledTimes(1);
        expect(handlers.activeTranscriptions.size).toBe(0);
    });

    test('cancels queued work without starting it and allows subsequent requests', async () => {
        const first = handlers.runTranscription(event, signal => new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true });
        }));
        const queued = jest.fn();
        const second = handlers.runTranscription(event, queued);
        expect(handlers.handleCancelTranscription(event).canceled).toBe(true);
        await expect(first).resolves.toEqual({ success: false, canceled: true });
        await expect(second).resolves.toEqual({ success: false, canceled: true });
        expect(queued).not.toHaveBeenCalled();
        await expect(handlers.runTranscription(event, async () => ({ success: true })))
            .resolves.toEqual({ success: true });
    });

    test('processes background speech after an active file without dropping segments', async () => {
        const { RecordingController } = require('../../src/renderer/controllers/RecordingController');
        const recording = Object.create(RecordingController.prototype);
        let finishFile;
        const file = handlers.runTranscription(event, () => new Promise(resolve => { finishFile = resolve; }));
        const infer = jest.fn(async () => {
            if (infer.mock.calls.length === 2) recording.ongoingTranscription.processingQueue = false;
            return { success: true, text: `segment ${infer.mock.calls.length}` };
        });
        global.window = { electronAPI: {
            transcribeAudio: () => handlers.runTranscription(event, infer)
        } };
        Object.assign(recording, {
            ongoingTranscription: {
                processingQueue: true, enabled: true, chunks: [], transcriptionText: '',
                chunkQueue: [{ chunkNumber: 1, blob: { arrayBuffer: async () => new ArrayBuffer(1) } }]
            },
            statusController: { beginTranscription: () => ({ canceled: false }), endTranscription: jest.fn() },
            _segmentChunkToWavs: async () => ({ wavBuffers: [new ArrayBuffer(1), new ArrayBuffer(1)], segments: [] }),
            generateContextPrompt: () => '', updateOngoingTranscriptionDisplay: jest.fn()
        });
        try {
            const background = recording.processTranscriptionQueue();
            for (let i = 0; i < 5; i++) await Promise.resolve();
            expect(infer).not.toHaveBeenCalled();
            finishFile({ success: true });
            await file;
            await background;
            expect(infer).toHaveBeenCalledTimes(2);
            expect(recording.ongoingTranscription.transcriptionText).toBe('segment 1 segment 2');
            expect(recording.ongoingTranscription.chunkQueue).toEqual([]);
        } finally {
            delete global.window;
        }
    });

    test('propagates real failures and releases the active operation', async () => {
        await expect(handlers.runTranscription(event, async () => { throw new Error('Disk failure'); }))
            .rejects.toThrow('Disk failure');
        expect(handlers.activeTranscriptions.size).toBe(0);
    });
});
