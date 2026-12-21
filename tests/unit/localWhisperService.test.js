const { describe, expect, it } = require('@jest/globals');
const { LocalWhisperService } = require('../../src/services/localWhisperService');

// Mock fs module
jest.mock('fs', () => ({
    existsSync: jest.fn(),
    readdirSync: jest.fn(),
    statSync: jest.fn(),
    mkdirSync: jest.fn(),
    writeFileSync: jest.fn(),
    unlinkSync: jest.fn(),
    readFileSync: jest.fn()
}));

// Mock child_process
jest.mock('child_process', () => ({
    spawn: jest.fn()
}));

const fs = require('fs');
const { spawn } = require('child_process');

describe('LocalWhisperService', () => {
    let service;
    const transcribeWithCli = (filePath, options) => service.transcribeFile(filePath, { language: 'en', ...options });

    beforeEach(() => {
        jest.resetAllMocks();
        
        // Default fs mocks
        fs.existsSync.mockReturnValue(false);
        fs.mkdirSync.mockReturnValue(undefined);
        // Default empty models directory
        fs.readdirSync.mockReturnValue([]);
        fs.statSync.mockReturnValue({ size: 1000000 });
        
        service = new LocalWhisperService();
    });

    describe('constructor', () => {
        it('should initialize with default settings', () => {
            // With our current setup, the default model will be 'base'
            // We'll test the real implementation separately
            expect(service.model).toBe('base');
            expect(service.language).toBe('auto');
            expect(service.threads).toBe(4);
            expect(service.translate).toBe(false);
            expect(service.initialPrompt).toBe('');
        });

        it('should prefer tiny model when available', () => {
            // Reset and setup mocks specifically for this test
            jest.clearAllMocks();
            fs.existsSync.mockReturnValue(true);
            fs.readdirSync.mockReturnValue(['ggml-tiny.bin', 'ggml-base.bin']);
            fs.statSync.mockReturnValue({ size: 1000000 });
            
            // Create a new service instance with our mocks
            const tinyService = new LocalWhisperService();
            expect(tinyService.model).toBe('tiny');
        });
    });

    describe('findWhisperBinary', () => {
        it('should return null when no binary found', () => {
            fs.existsSync.mockReturnValue(false);
            
            const result = service.findWhisperBinary();
            expect(result).toBeNull();
        });

        it('should find whisper-cli binary', () => {
            fs.existsSync.mockImplementation((path) => 
                path.includes('whisper-cli')
            );

            const result = service.findWhisperBinary();
            expect(result).toContain('whisper-cli');
        });
    });

    describe('isAvailable', () => {
        it('should return false when no binary path', () => {
            service.whisperPath = null;
            expect(service.isAvailable()).toBe(false);
        });

        it('should return true when binary exists', () => {
            service.whisperPath = '/path/to/whisper';
            fs.existsSync.mockReturnValue(true);
            
            expect(service.isAvailable()).toBe(true);
        });
    });

    describe('setModel', () => {
        it('should set valid model', () => {
            service.setModel('small');
            expect(service.model).toBe('small');
        });

        it('should throw error for invalid model', () => {
            expect(() => service.setModel('invalid')).toThrow('Invalid model');
        });
    });

    describe('setLanguage', () => {
        it('should set language', () => {
            service.setLanguage('en');
            expect(service.language).toBe('en');
        });
    });

    describe('setThreads', () => {
        it('should set valid thread count', () => {
            service.setThreads(8);
            expect(service.threads).toBe(8);
        });

        it('should throw error for invalid thread count', () => {
            expect(() => service.setThreads(0)).toThrow('Thread count must be between 1 and 16');
        });
    });
    
    describe('setInitialPrompt', () => {
        it('should set initial prompt', () => {
            const prompt = 'Technical terms: JavaScript, Node.js, React';
            service.setInitialPrompt(prompt);
            expect(service.initialPrompt).toBe(prompt);
        });
        
        it('should throw error for non-string prompt', () => {
            expect(() => service.setInitialPrompt(123)).toThrow('Initial prompt must be a string');
            expect(() => service.setInitialPrompt(null)).toThrow('Initial prompt must be a string');
            expect(() => service.setInitialPrompt(undefined)).toThrow('Initial prompt must be a string');
            expect(() => service.setInitialPrompt({})).toThrow('Initial prompt must be a string');
        });
    });
    
    describe('getInitialPrompt', () => {
        it('should return the current initial prompt', () => {
            const prompt = 'Test prompt';
            service.initialPrompt = prompt;
            expect(service.getInitialPrompt()).toBe(prompt);
        });
    });
    
    describe('clearInitialPrompt', () => {
        it('should clear the initial prompt', () => {
            service.initialPrompt = 'Test prompt';
            service.clearInitialPrompt();
            expect(service.initialPrompt).toBe('');
        });
    });

    describe('setUseGpu', () => {
        it('should enable GPU', () => {
            service.setUseGpu(true);
            expect(service.useGpu).toBe(true);
        });

        it('should disable GPU', () => {
            service.setUseGpu(false);
            expect(service.useGpu).toBe(false);
        });

        it('should coerce to boolean', () => {
            service.setUseGpu(1);
            expect(service.useGpu).toBe(true);
            service.setUseGpu(0);
            expect(service.useGpu).toBe(false);
        });
    });

    describe('setFlashAttn', () => {
        it('should enable flash attention', () => {
            service.setFlashAttn(true);
            expect(service.flashAttn).toBe(true);
        });

        it('should disable flash attention', () => {
            service.setFlashAttn(false);
            expect(service.flashAttn).toBe(false);
        });
    });

    describe('setGpuDevice', () => {
        it('should set valid device ID', () => {
            service.setGpuDevice(1);
            expect(service.gpuDevice).toBe(1);
        });

        it('should accept 0', () => {
            service.setGpuDevice(0);
            expect(service.gpuDevice).toBe(0);
        });

        it('should throw error for negative device ID', () => {
            expect(() => service.setGpuDevice(-1)).toThrow('GPU device ID must be a non-negative integer');
        });

        it('should throw error for non-numeric device ID', () => {
            expect(() => service.setGpuDevice('abc')).toThrow('GPU device ID must be a non-negative integer');
        });
    });

    describe('buildGpuArgs', () => {
        it('should return --no-gpu when GPU is disabled', () => {
            expect(service.buildGpuArgs(false, true, 0)).toEqual(['--no-gpu']);
        });

        it('should return --flash-attn when GPU enabled with flash attention', () => {
            const args = service.buildGpuArgs(true, true, 0);
            expect(args).toContain('--flash-attn');
            expect(args).not.toContain('--no-gpu');
        });

        it('should return --no-flash-attn when GPU enabled without flash attention', () => {
            const args = service.buildGpuArgs(true, false, 0);
            expect(args).toContain('--no-flash-attn');
            expect(args).not.toContain('--no-gpu');
        });

        it('should include --device for non-zero GPU device', () => {
            const args = service.buildGpuArgs(true, true, 2);
            expect(args).toContain('--device');
            expect(args).toContain('2');
        });

        it('should not include --device for device 0', () => {
            const args = service.buildGpuArgs(true, true, 0);
            expect(args).not.toContain('--device');
        });

        it('should not include flash-attn flags when GPU is disabled', () => {
            const args = service.buildGpuArgs(false, true, 0);
            expect(args).toEqual(['--no-gpu']);
            expect(args).not.toContain('--flash-attn');
        });
    });

    describe('detectGpuInfo', () => {
        it('should return an object with expected fields', () => {
            const { LocalWhisperService } = require('../../src/services/localWhisperService');
            const info = LocalWhisperService.detectGpuInfo();
            expect(info).toHaveProperty('platform');
            expect(info).toHaveProperty('isAppleSilicon');
            expect(info).toHaveProperty('expectedBackend');
            expect(info).toHaveProperty('gpuLikely');
            expect(typeof info.platform).toBe('string');
            expect(typeof info.isAppleSilicon).toBe('boolean');
            expect(typeof info.gpuLikely).toBe('boolean');
        });
    });

    describe('getAvailableModels', () => {
        it('should return empty array when models directory does not exist', () => {
            // Override the default mock for this specific test
            fs.existsSync.mockReturnValue(false);
            fs.readdirSync.mockReturnValue([]);
            
            const models = service.getAvailableModels();
            expect(models).toEqual([]);
        });

        it('should return available models', () => {
            fs.existsSync.mockReturnValue(true);
            fs.readdirSync.mockReturnValue(['ggml-base.bin', 'ggml-small.bin']);
            fs.statSync.mockReturnValue({ size: 1000000 });
            
            const models = service.getAvailableModels();
            expect(models).toHaveLength(2);
            expect(models[0].name).toBe('base');
            expect(models[1].name).toBe('small');
        });
    });

    describe('testInstallation', () => {
        it('should return error when binary not available', async () => {
            service.whisperPath = null;
            
            const result = await service.testInstallation();
            
            expect(result).toEqual({
                success: false,
                error: 'whisper.cpp binary not found'
            });
        });

        it('should return success when binary and models available', async () => {
            service.whisperPath = '/path/to/whisper';
            fs.existsSync.mockReturnValue(true);
            fs.readdirSync.mockReturnValue(['ggml-base.bin']);
            fs.statSync.mockReturnValue({ size: 1000000 });
            
            const result = await service.testInstallation();
            
            expect(result.success).toBe(true);
            expect(result.whisperPath).toBe('/path/to/whisper');
            expect(result.models).toHaveLength(1);
        });
    });

    describe('sanitizePrompt', () => {
        it('should return empty string for null/undefined input', () => {
            expect(service.sanitizePrompt(null)).toBe('');
            expect(service.sanitizePrompt(undefined)).toBe('');
            expect(service.sanitizePrompt('')).toBe('');
        });

        it('should return empty string for non-string input', () => {
            expect(service.sanitizePrompt(123)).toBe('');
            expect(service.sanitizePrompt({})).toBe('');
            expect(service.sanitizePrompt([])).toBe('');
        });

        it('should handle normal text correctly', () => {
            const input = 'Hello world this is a test';
            const result = service.sanitizePrompt(input);
            expect(result).toBe('Hello world this is a test');
        });

        it('should remove special characters that could cause shell parsing issues', () => {
            const input = 'Hello*world?test[bracket]{brace}|pipe&and;semi<less>greater()parens$dollar`backtick\\backslash!exclamation';
            const result = service.sanitizePrompt(input);
            expect(result).toBe('Helloworldtestbracketbracepipeandsemilessgreaterparensdollarbacktickbackslashexclamation');
        });

        it('should remove quotes that could break command parsing', () => {
            const input = 'Hello "quoted text" and \'single quotes\'';
            const result = service.sanitizePrompt(input);
            expect(result).toBe('Hello quoted text and single quotes');
        });

        it('should replace multiple spaces with single space', () => {
            const input = 'Hello     world    with   multiple spaces';
            const result = service.sanitizePrompt(input);
            expect(result).toBe('Hello world with multiple spaces');
        });

        it('should trim whitespace', () => {
            const input = '   Hello world   ';
            const result = service.sanitizePrompt(input);
            expect(result).toBe('Hello world');
        });

        it('should truncate prompts longer than 1000 characters from beginning', () => {
            // Create a string longer than 1000 characters where truncation will remove all A's  
            // 150 A's + 950 B's = 1100 total. Truncating to 1000 removes first 100, leaving 50 A's + 950 B's
            // So let's use 50 A's + 1050 B's = 1100 total. Truncating removes first 100 which removes all A's
            const longPrompt = 'A'.repeat(50) + 'B'.repeat(1050); // 1100 chars total
            const result = service.sanitizePrompt(longPrompt);
            
            // Should be truncated to 1000 characters, keeping the end
            expect(result.length).toBeLessThanOrEqual(1000);
            expect(result.startsWith('A')).toBe(false); // Should not start with 'A' from beginning
            expect(result.startsWith('B')).toBe(true); // Should start with 'B' after truncation
            expect(result.endsWith('B')).toBe(true); // Should end with 'B' (keeping the end)
            expect(result.includes('A')).toBe(false); // Should not contain 'A' after truncation
        });

        it('should handle complex real-world prompt text', () => {
            const input = 'Previous transcription: "Hello, how are you?" Next speaker said: Well, I\'m doing fine! [background noise] *music*';
            const result = service.sanitizePrompt(input);
            expect(result).toBe('Previous transcription: Hello, how are you Next speaker said: Well, Im doing fine background noise music');
        });

        it('should preserve regular punctuation', () => {
            const input = 'Hello, how are you? I am fine. Thanks!';
            const result = service.sanitizePrompt(input);
            expect(result).toBe('Hello, how are you I am fine. Thanks');
        });
    });

    describe('context prompt argument handling', () => {
        let mockSpawn;
        let mockProcess;

        beforeEach(() => {
            // Setup mock process
            mockProcess = {
                stdout: { on: jest.fn() },
                stderr: { on: jest.fn() },
                on: jest.fn(),
                kill: jest.fn()
            };

            mockSpawn = jest.fn().mockReturnValue(mockProcess);
            spawn.mockImplementation(mockSpawn);

            // Setup service for transcription
            service.whisperPath = '/path/to/whisper-cli';
            fs.existsSync.mockReturnValue(true);
            fs.readdirSync.mockReturnValue(['ggml-base.bin']);
            fs.statSync.mockReturnValue({ size: 1000000 });
        });

        it('should include context prompt in arguments when provided', async () => {
            const contextPrompt = 'Hello world';
            
            // Mock the process to complete immediately
            mockProcess.on.mockImplementation((event, callback) => {
                if (event === 'close') {
                    setTimeout(() => callback(0), 10);
                }
            });

            // Mock JSON output file
            const jsonOutput = {
                transcription: [{
                    timestamps: { from: '00:00:00,000', to: '00:00:05,000' },
                    offsets: { from: 0, to: 5000 },
                    text: 'Test transcription'
                }]
            };
            fs.readFileSync = jest.fn().mockReturnValue(JSON.stringify(jsonOutput));

            // Call transcribeFile with context prompt
            const promise = transcribeWithCli('/path/to/audio.wav', {
                contextPrompt: contextPrompt
            });

            // Trigger the close event to resolve the promise
            const closeCallback = mockProcess.on.mock.calls.find(call => call[0] === 'close')[1];
            closeCallback(0);

            await promise;

            // Check the actual arguments passed to whisper-cli
            const whisperArgs = mockSpawn.mock.calls[1][1]; // Second call (whisper-cli)
            expect(whisperArgs).toContain('--prompt');
            expect(whisperArgs).toContain('Hello world');
        });

        it('should sanitize context prompt before adding to arguments', async () => {
            const contextPrompt = 'Hello & world*';
            
            mockProcess.on.mockImplementation((event, callback) => {
                if (event === 'close') {
                    setTimeout(() => callback(0), 10);
                }
            });

            const jsonOutput = {
                transcription: [{
                    timestamps: { from: '00:00:00,000', to: '00:00:05,000' },
                    offsets: { from: 0, to: 5000 },
                    text: 'Test transcription'
                }]
            };
            fs.readFileSync = jest.fn().mockReturnValue(JSON.stringify(jsonOutput));

            const promise = transcribeWithCli('/path/to/audio.wav', {
                contextPrompt: contextPrompt
            });

            const closeCallback = mockProcess.on.mock.calls.find(call => call[0] === 'close')[1];
            closeCallback(0);

            await promise;

            // Check that prompt was sanitized (special characters removed)
            const whisperArgs = mockSpawn.mock.calls[1][1]; // Second call (whisper-cli)
            expect(whisperArgs).toContain('--prompt');
            expect(whisperArgs).toContain('Hello world');
        });

        it('should prioritize context prompt over initial prompt', async () => {
            const initialPrompt = 'Initial setup prompt';
            const contextPrompt = 'Context prompt takes precedence';
            
            service.setInitialPrompt(initialPrompt);
            
            mockProcess.on.mockImplementation((event, callback) => {
                if (event === 'close') {
                    setTimeout(() => callback(0), 10);
                }
            });

            const jsonOutput = {
                transcription: [{
                    timestamps: { from: '00:00:00,000', to: '00:00:05,000' },
                    offsets: { from: 0, to: 5000 },
                    text: 'Test transcription'
                }]
            };
            fs.readFileSync = jest.fn().mockReturnValue(JSON.stringify(jsonOutput));

            const promise = transcribeWithCli('/path/to/audio.wav', {
                contextPrompt: contextPrompt
            });

            const closeCallback = mockProcess.on.mock.calls.find(call => call[0] === 'close')[1];
            closeCallback(0);

            await promise;

            // Should use context prompt, not initial prompt (check whisper-cli call, not ffmpeg)
            const spawnArgs = mockSpawn.mock.calls[1][1]; // Second call (whisper-cli)
            expect(spawnArgs).toContain('--prompt');
            expect(spawnArgs).toContain('Context prompt takes precedence');
            expect(spawnArgs).not.toContain('Initial setup prompt');
        });

        it('should use initial prompt when no context prompt provided', async () => {
            const initialPrompt = 'Initial setup prompt';
            service.setInitialPrompt(initialPrompt);
            
            mockProcess.on.mockImplementation((event, callback) => {
                if (event === 'close') {
                    setTimeout(() => callback(0), 10);
                }
            });

            const jsonOutput = {
                transcription: [{
                    timestamps: { from: '00:00:00,000', to: '00:00:05,000' },
                    offsets: { from: 0, to: 5000 },
                    text: 'Test transcription'
                }]
            };
            fs.readFileSync = jest.fn().mockReturnValue(JSON.stringify(jsonOutput));

            const promise = transcribeWithCli('/path/to/audio.wav', {
                useInitialPrompt: true
            });

            const closeCallback = mockProcess.on.mock.calls.find(call => call[0] === 'close')[1];
            closeCallback(0);

            await promise;

            // Check that initial prompt is used
            const whisperArgs = mockSpawn.mock.calls[1][1]; // Second call (whisper-cli)
            expect(whisperArgs).toContain('--prompt');
            expect(whisperArgs).toContain('Initial setup prompt');
        });

        it('should not include prompt arguments when no prompt provided', async () => {
            mockProcess.on.mockImplementation((event, callback) => {
                if (event === 'close') {
                    setTimeout(() => callback(0), 10);
                }
            });

            const jsonOutput = {
                transcription: [{
                    timestamps: { from: '00:00:00,000', to: '00:00:05,000' },
                    offsets: { from: 0, to: 5000 },
                    text: 'Test transcription'
                }]
            };
            fs.readFileSync = jest.fn().mockReturnValue(JSON.stringify(jsonOutput));

            const promise = transcribeWithCli('/path/to/audio.wav', {});

            const closeCallback = mockProcess.on.mock.calls.find(call => call[0] === 'close')[1];
            closeCallback(0);

            await promise;

            // Should not include --prompt in arguments (check whisper-cli call)
            const spawnArgs = mockSpawn.mock.calls[1][1]; // Second call (whisper-cli)
            expect(spawnArgs).not.toContain('--prompt');
        });

        it('should handle empty context prompt gracefully', async () => {
            mockProcess.on.mockImplementation((event, callback) => {
                if (event === 'close') {
                    setTimeout(() => callback(0), 10);
                }
            });

            const jsonOutput = {
                transcription: [{
                    timestamps: { from: '00:00:00,000', to: '00:00:05,000' },
                    offsets: { from: 0, to: 5000 },
                    text: 'Test transcription'
                }]
            };
            fs.readFileSync = jest.fn().mockReturnValue(JSON.stringify(jsonOutput));

            const promise = transcribeWithCli('/path/to/audio.wav', {
                contextPrompt: '   '  // Just whitespace
            });

            const closeCallback = mockProcess.on.mock.calls.find(call => call[0] === 'close')[1];
            closeCallback(0);

            await promise;

            // Should not include --prompt for empty context (check whisper-cli call)
            const spawnArgs = mockSpawn.mock.calls[1][1]; // Second call (whisper-cli)
            expect(spawnArgs).not.toContain('--prompt');
        });

        it('should create proper argument structure with context prompt', async () => {
            const contextPrompt = 'Test context';
            
            mockProcess.on.mockImplementation((event, callback) => {
                if (event === 'close') {
                    setTimeout(() => callback(0), 10);
                }
            });

            const jsonOutput = {
                transcription: [{
                    timestamps: { from: '00:00:00,000', to: '00:00:05,000' },
                    offsets: { from: 0, to: 5000 },
                    text: 'Test transcription'
                }]
            };
            fs.readFileSync = jest.fn().mockReturnValue(JSON.stringify(jsonOutput));

            const promise = transcribeWithCli('/path/to/audio.wav', {
                contextPrompt: contextPrompt
            });

            const closeCallback = mockProcess.on.mock.calls.find(call => call[0] === 'close')[1];
            closeCallback(0);

            await promise;

            const spawnArgs = mockSpawn.mock.calls[1][1]; // Second call (whisper-cli)
            const promptIndex = spawnArgs.indexOf('--prompt');
            
            // Verify proper argument structure
            expect(promptIndex).toBeGreaterThan(-1);
            expect(spawnArgs[promptIndex + 1]).toBe('Test context');
            
            // Verify next argument is a flag (starts with -)
            if (promptIndex + 2 < spawnArgs.length) {
                expect(spawnArgs[promptIndex + 2]).toMatch(/^-/);
            }
        });
    });

    describe('setTranslate', () => {
        it('should set translate flag to true', () => {
            service.setTranslate(true);
            expect(service.translate).toBe(true);
        });

        it('should set translate flag to false', () => {
            service.setTranslate(true);
            service.setTranslate(false);
            expect(service.translate).toBe(false);
        });
    });

    describe('getFileSize', () => {
        it('should return human-readable size', () => {
            fs.statSync.mockReturnValue({ size: 1024 * 1024 });
            const result = service.getFileSize('/some/file.bin');
            expect(result).toMatch(/MB|KB|Bytes/);
        });

        it('should return Unknown when statSync throws', () => {
            fs.statSync.mockImplementation(() => { throw new Error('no access'); });
            const result = service.getFileSize('/bad/path.bin');
            expect(result).toBe('Unknown');
        });

        it('should return 0 Bytes for zero-size file', () => {
            fs.statSync.mockReturnValue({ size: 0 });
            const result = service.getFileSize('/empty/file.bin');
            expect(result).toBe('0 Bytes');
        });
    });

    describe('normalizeSegments', () => {
        it('should return empty array for non-array input', () => {
            expect(service.normalizeSegments(null)).toEqual([]);
            expect(service.normalizeSegments('string')).toEqual([]);
            expect(service.normalizeSegments({})).toEqual([]);
        });

        it('should normalize segments with offsets format', () => {
            const raw = [{ offsets: { from: 1000, to: 5000 }, text: 'Hello' }];
            const result = service.normalizeSegments(raw);
            expect(result[0].start).toBe(1);
            expect(result[0].end).toBe(5);
            expect(result[0].text).toBe('Hello');
        });

        it('should normalize segments with timestamps format', () => {
            const raw = [{ timestamps: { from: '00:00:01,000', to: '00:00:05,500' }, text: 'World' }];
            const result = service.normalizeSegments(raw);
            expect(result[0].start).toBeCloseTo(1, 1);
            expect(result[0].end).toBeCloseTo(5.5, 1);
            expect(result[0].text).toBe('World');
        });

        it('should normalize segments already in start/end format', () => {
            const raw = [{ start: 2.5, end: 8.0, text: 'Test' }];
            const result = service.normalizeSegments(raw);
            expect(result[0].start).toBe(2.5);
            expect(result[0].end).toBe(8.0);
            expect(result[0].text).toBe('Test');
        });

        it('keeps damaged segment data safe for the timeline', () => {
            const raw = [null, { offsets: { from: -1 }, text: 17 }];
            expect(service.normalizeSegments(raw)).toEqual([
                { start: 0, end: 0, text: '' },
                { start: 0, end: 0, text: '' }
            ]);
        });

        it('should handle unknown segment format with fallback', () => {
            const raw = [{ unknownField: 'x', text: 'Fallback text' }];
            const result = service.normalizeSegments(raw);
            expect(result[0].text).toBe('Fallback text');
        });
    });

    describe('removeDecoderLoops', () => {
        const repeatedText = 'И чтобы оно было гранулярным.';

        it('keeps one copy at the original timestamp when a decoder loop stalls', () => {
            const before = { start: 2226.54, end: 2244.54, text: 'Во-первых…' };
            const first = { start: 2244.54, end: 2246.54, text: repeatedText };
            const after = { start: 2248.54, end: 2252.54, text: 'Следующая реплика.' };
            const segments = [
                before,
                first,
                { start: 2246.54, end: 2247.54, text: repeatedText },
                { start: 2247.54, end: 2247.54, text: repeatedText },
                { start: 2247.54, end: 2248.54, text: repeatedText },
                after
            ];

            expect(service.removeDecoderLoops(segments)).toEqual([before, first, after]);
        });

        it('preserves repeated speech with advancing timestamps', () => {
            const segments = [0, 1, 2, 3].map(start => ({
                start, end: start + 1, text: repeatedText
            }));

            expect(service.removeDecoderLoops(segments)).toEqual(segments);
        });
    });

    describe('parseTimestampString', () => {
        it('should return 0 for null/undefined/non-string input', () => {
            expect(service.parseTimestampString(null)).toBe(0);
            expect(service.parseTimestampString(undefined)).toBe(0);
            expect(service.parseTimestampString(123)).toBe(0);
        });

        it('should parse valid timestamp string', () => {
            expect(service.parseTimestampString('00:00:07,560')).toBeCloseTo(7.56, 2);
            expect(service.parseTimestampString('01:02:03,000')).toBeCloseTo(3723, 0);
        });

        it('should return 0 for malformed timestamp', () => {
            expect(service.parseTimestampString('bad:format')).toBe(0);
            expect(service.parseTimestampString('')).toBe(0);
        });
    });

    describe('isVideoFile / isSupportedAudioFile', () => {
        it('should detect video files correctly', () => {
            expect(service.isVideoFile('/path/video.mp4')).toBe(true);
            expect(service.isVideoFile('/path/video.mov')).toBe(true);
            expect(service.isVideoFile('/path/video.avi')).toBe(true);
            expect(service.isVideoFile('/path/audio.wav')).toBe(false);
        });

        it('should detect supported audio files correctly', () => {
            expect(service.isSupportedAudioFile('/path/audio.wav')).toBe(true);
            expect(service.isSupportedAudioFile('/path/audio.mp3')).toBe(true);
            expect(service.isSupportedAudioFile('/path/audio.flac')).toBe(true);
            expect(service.isSupportedAudioFile('/path/video.mp4')).toBe(false);
        });
    });

    describe('extractTextFromOutput / detectLanguageFromOutput / extractDuration', () => {
        it('should extract text from whisper stdout', () => {
            const output = '[00:00:00.000 --> 00:00:05.000]  Hello world\n[00:00:05.000 --> 00:00:10.000]  Goodbye';
            const result = service.extractTextFromOutput(output);
            expect(result).toContain('Hello world');
        });

        it('should detect language from output', () => {
            const output = 'auto-detected language: en with probability 0.98';
            expect(service.detectLanguageFromOutput(output)).toBe('en');
        });

        it('should return null if no language detected', () => {
            expect(service.detectLanguageFromOutput('no language here')).toBeNull();
        });

        it('should extract duration from output', () => {
            const output = 'total time = 1234.56 ms';
            expect(service.extractDuration(output)).toBeCloseTo(1234.56, 1);
        });

        it('should return null if no duration found', () => {
            expect(service.extractDuration('no duration here')).toBeNull();
        });
    });

    describe('GPU acceleration - detectGpuInfo platform branches', () => {
        const originalPlatform = process.platform;

        afterEach(() => {
            Object.defineProperty(process, 'platform', { value: originalPlatform, writable: true });
            jest.restoreAllMocks();
        });

        it('should detect metal for darwin + Apple Silicon', () => {
            Object.defineProperty(process, 'platform', { value: 'darwin', writable: true });
            const os = require('os');
            jest.spyOn(os, 'cpus').mockReturnValue([{ model: 'Apple M1' }]);

            const { LocalWhisperService: LWS } = require('../../src/services/localWhisperService');
            const info = LWS.detectGpuInfo();
            expect(info.expectedBackend).toBe('metal');
            expect(info.isAppleSilicon).toBe(true);
            expect(info.gpuLikely).toBe(true);
        });

        it('should detect cpu for darwin + Intel', () => {
            Object.defineProperty(process, 'platform', { value: 'darwin', writable: true });
            const os = require('os');
            jest.spyOn(os, 'cpus').mockReturnValue([{ model: 'Intel Core i7' }]);

            const { LocalWhisperService: LWS } = require('../../src/services/localWhisperService');
            const info = LWS.detectGpuInfo();
            expect(info.expectedBackend).toBe('cpu');
            expect(info.isAppleSilicon).toBe(false);
            expect(info.gpuLikely).toBe(false);
        });

        it('should detect gpu for win32', () => {
            Object.defineProperty(process, 'platform', { value: 'win32', writable: true });
            const { LocalWhisperService: LWS } = require('../../src/services/localWhisperService');
            const info = LWS.detectGpuInfo();
            expect(info.expectedBackend).toBe('gpu');
            expect(info.gpuLikely).toBe(true);
        });

        it('should detect gpu for linux', () => {
            Object.defineProperty(process, 'platform', { value: 'linux', writable: true });
            const { LocalWhisperService: LWS } = require('../../src/services/localWhisperService');
            const info = LWS.detectGpuInfo();
            expect(info.expectedBackend).toBe('gpu');
            expect(info.gpuLikely).toBe(true);
        });

        it('should detect cpu for unknown platforms', () => {
            Object.defineProperty(process, 'platform', { value: 'freebsd', writable: true });
            const { LocalWhisperService: LWS } = require('../../src/services/localWhisperService');
            const info = LWS.detectGpuInfo();
            expect(info.expectedBackend).toBe('cpu');
            expect(info.gpuLikely).toBe(false);
        });

        it('should detect cpu for darwin with empty cpus list', () => {
            Object.defineProperty(process, 'platform', { value: 'darwin', writable: true });
            const os = require('os');
            jest.spyOn(os, 'cpus').mockReturnValue([]);

            const { LocalWhisperService: LWS } = require('../../src/services/localWhisperService');
            const info = LWS.detectGpuInfo();
            expect(info.expectedBackend).toBe('cpu');
            expect(info.gpuLikely).toBe(false);
        });
    });

    describe('GPU acceleration - flags passed in transcribeFile', () => {
        const makeProcess = (closeCode = 0, stderrData = '') => {
            const proc = {
                stdout: { on: jest.fn() },
                stderr: { on: jest.fn() },
                on: jest.fn(),
                kill: jest.fn()
            };
            proc.stderr.on.mockImplementation((event, cb) => {
                if (event === 'data' && stderrData) {
                    setTimeout(() => cb(Buffer.from(stderrData)), 1);
                }
            });
            proc.on.mockImplementation((event, cb) => {
                if (event === 'close') setTimeout(() => cb(closeCode), 10);
            });
            return proc;
        };

        const jsonOutput = JSON.stringify({
            transcription: [{
                timestamps: { from: '00:00:00,000', to: '00:00:05,000' },
                offsets: { from: 0, to: 5000 },
                text: 'GPU test'
            }]
        });

        beforeEach(() => {
            service.whisperPath = '/path/to/whisper-cli';
            fs.existsSync.mockReturnValue(true);
            fs.readdirSync.mockReturnValue(['ggml-base.bin']);
            fs.statSync.mockReturnValue({ size: 1000000 });
            fs.readFileSync = jest.fn().mockReturnValue(jsonOutput);
        });

        it('should pass --flash-attn when GPU enabled with flash attention', async () => {
            spawn.mockImplementationOnce(() => makeProcess(0))
                .mockImplementationOnce(() => makeProcess(0));

            await transcribeWithCli('/path/to/audio.wav', {
                useGpu: true,
                flashAttn: true
            });

            const whisperArgs = spawn.mock.calls[1][1];
            expect(whisperArgs).toContain('--flash-attn');
            expect(whisperArgs).not.toContain('--no-gpu');
        });

        it('should pass --no-gpu when GPU is disabled', async () => {
            spawn.mockImplementationOnce(() => makeProcess(0))
                .mockImplementationOnce(() => makeProcess(0));

            await transcribeWithCli('/path/to/audio.wav', {
                useGpu: false
            });

            const whisperArgs = spawn.mock.calls[1][1];
            expect(whisperArgs).toContain('--no-gpu');
            expect(whisperArgs).not.toContain('--flash-attn');
        });

        it('should pass --no-flash-attn when flash attention is disabled', async () => {
            spawn.mockImplementationOnce(() => makeProcess(0))
                .mockImplementationOnce(() => makeProcess(0));

            await transcribeWithCli('/path/to/audio.wav', {
                useGpu: true,
                flashAttn: false
            });

            const whisperArgs = spawn.mock.calls[1][1];
            expect(whisperArgs).toContain('--no-flash-attn');
            expect(whisperArgs).not.toContain('--no-gpu');
        });

        it('should pass --device for non-zero GPU device', async () => {
            spawn.mockImplementationOnce(() => makeProcess(0))
                .mockImplementationOnce(() => makeProcess(0));

            await transcribeWithCli('/path/to/audio.wav', {
                useGpu: true,
                flashAttn: true,
                gpuDevice: 2
            });

            const whisperArgs = spawn.mock.calls[1][1];
            expect(whisperArgs).toContain('--device');
            expect(whisperArgs).toContain('2');
        });

        it('should pass -tr flag when translate is true', async () => {
            spawn.mockImplementationOnce(() => makeProcess(0))
                .mockImplementationOnce(() => makeProcess(0));

            await transcribeWithCli('/path/to/audio.wav', {
                translate: true,
                useGpu: false
            });

            const whisperArgs = spawn.mock.calls[1][1];
            expect(whisperArgs).toContain('-tr');
        });

        it('should pass -l flag when language is not auto', async () => {
            spawn.mockImplementationOnce(() => makeProcess(0))
                .mockImplementationOnce(() => makeProcess(0));

            await transcribeWithCli('/path/to/audio.wav', {
                language: 'en',
                useGpu: false
            });

            const whisperArgs = spawn.mock.calls[1][1];
            expect(whisperArgs).toContain('-l');
            expect(whisperArgs).toContain('en');
        });
    });

    describe('GPU acceleration - fallback behavior', () => {
        const jsonOutput = JSON.stringify({
            transcription: [{
                timestamps: { from: '00:00:00,000', to: '00:00:05,000' },
                offsets: { from: 0, to: 5000 },
                text: 'Fallback result'
            }]
        });

        const makeProcess = (closeCode = 0, stderrData = '') => {
            const proc = {
                stdout: { on: jest.fn() },
                stderr: { on: jest.fn() },
                on: jest.fn(),
                kill: jest.fn()
            };
            proc.stderr.on.mockImplementation((event, cb) => {
                if (event === 'data' && stderrData) {
                    setTimeout(() => cb(Buffer.from(stderrData)), 1);
                }
            });
            proc.on.mockImplementation((event, cb) => {
                if (event === 'close') setTimeout(() => cb(closeCode), 15);
            });
            return proc;
        };

        beforeEach(() => {
            service.whisperPath = '/path/to/whisper-cli';
            fs.existsSync.mockReturnValue(true);
            fs.readdirSync.mockReturnValue(['ggml-base.bin']);
            fs.statSync.mockReturnValue({ size: 1000000 });
            fs.readFileSync = jest.fn().mockReturnValue(jsonOutput);
        });

        it('should fallback to CPU when GPU fails', async () => {
            const originalImpl = service.transcribeFile.bind(service);
            const transcribeSpy = jest.spyOn(service, 'transcribeFile');
            let callCount = 0;

            transcribeSpy.mockImplementation((fp, opts) => {
                callCount++;
                if (callCount === 1) {
                    return originalImpl(fp, opts);
                }
                return Promise.resolve({ success: true, text: 'CPU fallback result' });
            });

            spawn.mockImplementationOnce(() => makeProcess(0))
                .mockImplementationOnce(() => makeProcess(1, 'ggml_metal not compiled'));

            const result = await transcribeWithCli('/path/to/audio.wav', {
                useGpu: true,
                flashAttn: true
            });

            expect(result.text).toBe('CPU fallback result');
            expect(transcribeSpy).toHaveBeenCalledTimes(2);
            expect(transcribeSpy).toHaveBeenNthCalledWith(2,
                '/path/to/audio.wav',
                expect.objectContaining({ useGpu: false })
            );
        });

        it('should not retry when non-GPU error occurs (GPU off)', async () => {
            spawn.mockImplementationOnce(() => makeProcess(0))
                .mockImplementationOnce(() => makeProcess(1, 'some unrelated error'));

            await expect(
                transcribeWithCli('/path/to/audio.wav', {
                    useGpu: false
                })
            ).rejects.toThrow();

            expect(spawn).toHaveBeenCalledTimes(2);
        });
    });

    describe('transcribeFile edge cases', () => {
        it('should throw when whisper.cpp is not available', async () => {
            service.whisperPath = null;
            await expect(
                transcribeWithCli('/path/to/audio.wav', {})
            ).rejects.toThrow('whisper.cpp is not available');
        });

        it('should throw when input file does not exist', async () => {
            service.whisperPath = '/path/to/whisper';
            fs.existsSync.mockImplementation((p) => p === '/path/to/whisper');

            await expect(
                transcribeWithCli('/nonexistent/audio.wav', {})
            ).rejects.toThrow('Input file does not exist');
        });

        it('should throw for unsupported file format', async () => {
            service.whisperPath = '/path/to/whisper';
            fs.existsSync.mockReturnValue(true);
            fs.statSync.mockReturnValue({ size: 1000 });

            await expect(
                transcribeWithCli('/path/to/file.xyz', {})
            ).rejects.toThrow('Unsupported file format');
        });

        it('should throw when model is not found', async () => {
            service.whisperPath = '/path/to/whisper';
            fs.existsSync.mockImplementation((p) => {
                if (p.includes('/models/')) return false;
                return true;
            });
            fs.statSync.mockReturnValue({ size: 1000 });
            fs.readdirSync.mockReturnValue([]);

            const makeProcess = (closeCode = 0) => {
                const proc = {
                    stdout: { on: jest.fn() },
                    stderr: { on: jest.fn() },
                    on: jest.fn(),
                    kill: jest.fn()
                };
                proc.on.mockImplementation((event, cb) => {
                    if (event === 'close') setTimeout(() => cb(closeCode), 5);
                });
                return proc;
            };

            spawn.mockImplementationOnce(() => makeProcess(0));

            await expect(
                transcribeWithCli('/path/to/audio.wav', { model: 'nonexistent-model' })
            ).rejects.toThrow('Model \'nonexistent-model\' not found');
        });
    });

    describe('testInstallation edge cases', () => {
        it('should return error when no models found', async () => {
            service.whisperPath = '/path/to/whisper';
            fs.existsSync.mockReturnValue(true);
            fs.readdirSync.mockReturnValue([]);

            const result = await service.testInstallation();
            expect(result.success).toBe(false);
            expect(result.error).toBe('No Whisper models found');
        });
    });

    describe('validateAudioFile', () => {
        const makeFFprobeProcess = (closeCode, stdoutData = '', stderrData = '') => {
            const proc = {
                stdout: { on: jest.fn() },
                stderr: { on: jest.fn() },
                on: jest.fn(),
                kill: jest.fn()
            };
            proc.stdout.on.mockImplementation((event, cb) => {
                if (event === 'data' && stdoutData) setTimeout(() => cb(Buffer.from(stdoutData)), 1);
            });
            proc.stderr.on.mockImplementation((event, cb) => {
                if (event === 'data' && stderrData) setTimeout(() => cb(Buffer.from(stderrData)), 1);
            });
            proc.on.mockImplementation((event, cb) => {
                if (event === 'close') setTimeout(() => cb(closeCode), 10);
            });
            return proc;
        };

        it('should return valid for file with audio stream', async () => {
            const ffprobeOutput = JSON.stringify({
                streams: [{ codec_type: 'audio', codec_name: 'pcm_s16le' }]
            });
            spawn.mockReturnValueOnce(makeFFprobeProcess(0, ffprobeOutput));

            const result = await service.validateAudioFile('/path/to/audio.wav');
            expect(result.valid).toBe(true);
        });

        it('should return invalid for file with no audio stream', async () => {
            const ffprobeOutput = JSON.stringify({ streams: [] });
            spawn.mockReturnValueOnce(makeFFprobeProcess(0, ffprobeOutput));

            const result = await service.validateAudioFile('/path/to/video-only.mp4');
            expect(result.valid).toBe(false);
            expect(result.message).toContain('No audio stream');
        });

        it('should return invalid when ffprobe exits with error code', async () => {
            spawn.mockReturnValueOnce(makeFFprobeProcess(1, '', 'file not found'));

            const result = await service.validateAudioFile('/path/to/nonexistent.wav');
            expect(result.valid).toBe(false);
        });

        it('should return valid when ffprobe not installed (ENOENT)', async () => {
            const proc = {
                stdout: { on: jest.fn() },
                stderr: { on: jest.fn() },
                on: jest.fn(),
                kill: jest.fn()
            };
            proc.on.mockImplementation((event, cb) => {
                if (event === 'error') setTimeout(() => cb({ message: 'spawn ffprobe ENOENT' }), 5);
            });
            spawn.mockReturnValueOnce(proc);

            const result = await service.validateAudioFile('/path/to/audio.wav');
            expect(result.valid).toBe(true);
            expect(result.message).toContain('ffprobe not available');
        });

        it('should return invalid for other ffprobe spawn errors', async () => {
            const proc = {
                stdout: { on: jest.fn() },
                stderr: { on: jest.fn() },
                on: jest.fn(),
                kill: jest.fn()
            };
            proc.on.mockImplementation((event, cb) => {
                if (event === 'error') setTimeout(() => cb({ message: 'permission denied' }), 5);
            });
            spawn.mockReturnValueOnce(proc);

            const result = await service.validateAudioFile('/path/to/audio.wav');
            expect(result.valid).toBe(false);
        });

        it('should return invalid when ffprobe output is invalid JSON', async () => {
            spawn.mockReturnValueOnce(makeFFprobeProcess(0, 'not valid json'));

            const result = await service.validateAudioFile('/path/to/audio.wav');
            expect(result.valid).toBe(false);
        });
    });

    describe('transcribeFile - whisper stdout/stderr coverage', () => {
        const makeProcess = (closeCode = 0, stderrData = '', stdoutData = '') => {
            const proc = {
                stdout: { on: jest.fn() },
                stderr: { on: jest.fn() },
                on: jest.fn(),
                kill: jest.fn()
            };
            proc.stdout.on.mockImplementation((event, cb) => {
                if (event === 'data' && stdoutData) setTimeout(() => cb(Buffer.from(stdoutData)), 1);
            });
            proc.stderr.on.mockImplementation((event, cb) => {
                if (event === 'data' && stderrData) setTimeout(() => cb(Buffer.from(stderrData)), 1);
            });
            proc.on.mockImplementation((event, cb) => {
                if (event === 'close') setTimeout(() => cb(closeCode), 15);
            });
            return proc;
        };

        const jsonOutput = JSON.stringify({
            transcription: [{
                offsets: { from: 0, to: 5000 },
                text: 'Test output'
            }]
        });

        beforeEach(() => {
            service.whisperPath = '/path/to/whisper-cli';
            fs.existsSync.mockReturnValue(true);
            fs.readdirSync.mockReturnValue(['ggml-base.bin']);
            fs.statSync.mockReturnValue({ size: 1000000 });
            fs.readFileSync = jest.fn().mockReturnValue(jsonOutput);
        });

        it('should handle whisper stdout data during transcription', async () => {
            spawn.mockImplementationOnce(() => makeProcess(0))
                .mockImplementationOnce(() => makeProcess(0, '', '[00:00:00.000] Hello world'));

            const result = await transcribeWithCli('/path/to/audio.wav', {
                useGpu: false
            });

            expect(result.success).toBe(true);
        });

        it('should handle whisper stderr data during transcription', async () => {
            spawn.mockImplementationOnce(() => makeProcess(0))
                .mockImplementationOnce(() => makeProcess(0, 'whisper_print_timings: total time = 1234.56 ms', ''));

            const result = await transcribeWithCli('/path/to/audio.wav', {
                useGpu: false
            });

            expect(result.success).toBe(true);
        });

        it('should reject when whisper exits 0 but stderr has error messages', async () => {
            spawn.mockImplementationOnce(() => makeProcess(0))
                .mockImplementationOnce(() => makeProcess(0, 'error: something failed to process'));

            await expect(
                transcribeWithCli('/path/to/audio.wav', { useGpu: false })
            ).rejects.toThrow();
        });

        it('should use fallback text when JSON output file not found', async () => {
            fs.existsSync.mockImplementation((p) => {
                if (p.includes('.json')) return false;
                return true;
            });

            spawn.mockImplementationOnce(() => makeProcess(0))
                .mockImplementationOnce(() => makeProcess(0, '', '[00:00:01.000 --> 00:00:05.000] Fallback text'));

            const result = await transcribeWithCli('/path/to/audio.wav', {
                useGpu: false
            });

            expect(result.success).toBe(true);
        });
    });

    describe('findModelPath', () => {
        it('should find model with ggml- prefix', () => {
            fs.existsSync.mockImplementation((p) => p.includes('ggml-base.bin'));
            const result = service.findModelPath('base');
            expect(result).toContain('ggml-base.bin');
        });

        it('should find model without prefix', () => {
            fs.existsSync.mockImplementation((p) => p.endsWith('base.bin') && !p.includes('ggml-'));
            const result = service.findModelPath('base');
            expect(result).toContain('base.bin');
        });

        it('should return null when model not found', () => {
            fs.existsSync.mockReturnValue(false);
            const result = service.findModelPath('nonexistent');
            expect(result).toBeNull();
        });
    });

    describe('getModelInfo', () => {
        it('should return info for existing model', () => {
            fs.existsSync.mockReturnValue(true);
            fs.statSync.mockReturnValue({ size: 75000000 });
            const result = service.getModelInfo('base');
            expect(result.exists).toBe(true);
            expect(result.name).toBe('base');
        });

        it('should return info for non-existing model', () => {
            fs.existsSync.mockReturnValue(false);
            const result = service.getModelInfo('large');
            expect(result.exists).toBe(false);
            expect(result.size).toBeNull();
        });
    });

    describe('video file transcription (extractAudioFromVideo)', () => {
        const jsonOutput = JSON.stringify({
            transcription: [{ offsets: { from: 0, to: 5000 }, text: 'Video transcript' }]
        });

        const makeProc = (code = 0, stderrData = '', stdoutData = '') => {
            const proc = {
                stdout: { on: jest.fn() },
                stderr: { on: jest.fn() },
                on: jest.fn(),
                kill: jest.fn()
            };
            proc.stdout.on.mockImplementation((event, cb) => {
                if (event === 'data' && stdoutData) setTimeout(() => cb(Buffer.from(stdoutData)), 1);
            });
            proc.stderr.on.mockImplementation((event, cb) => {
                if (event === 'data' && stderrData) setTimeout(() => cb(Buffer.from(stderrData)), 1);
            });
            proc.on.mockImplementation((event, cb) => {
                if (event === 'close') setTimeout(() => cb(code), 12);
            });
            return proc;
        };

        beforeEach(() => {
            service.whisperPath = '/path/to/whisper-cli';
            fs.existsSync.mockReturnValue(true);
            fs.readdirSync.mockReturnValue(['ggml-base.bin']);
            fs.statSync.mockReturnValue({ size: 1000000 });
            fs.readFileSync = jest.fn().mockReturnValue(jsonOutput);
            fs.unlinkSync = jest.fn();
        });

        it('should extract audio from video and transcribe with GPU flag', async () => {
            spawn.mockImplementationOnce(() => makeProc(0, 'time=00:00:05'))
                .mockImplementationOnce(() => makeProc(0, 'time=00:00:05'))
                .mockImplementationOnce(() => makeProc(0));

            const result = await transcribeWithCli('/path/to/video.mp4', {
                useGpu: true,
                flashAttn: true
            });

            expect(result.success).toBe(true);
            const whisperArgs = spawn.mock.calls[2][1];
            expect(whisperArgs).toContain('--flash-attn');
        });

        it('should extract audio from video without GPU', async () => {
            spawn.mockImplementationOnce(() => makeProc(0, 'size=1234kB'))
                .mockImplementationOnce(() => makeProc(0, 'size=1234kB'))
                .mockImplementationOnce(() => makeProc(0));

            const result = await transcribeWithCli('/path/to/video.avi', {
                useGpu: false
            });

            expect(result.success).toBe(true);
            expect(spawn).toHaveBeenCalledTimes(3);
        });

        it('should throw when video audio extraction fails', async () => {
            spawn.mockImplementationOnce(() => makeProc(1, 'ffmpeg error'));

            await expect(
                transcribeWithCli('/path/to/video.mp4', { useGpu: false })
            ).rejects.toThrow('Audio processing failed');
        });

        it('should throw when audio conversion fails after extraction', async () => {
            const extractProc = makeProc(0);
            const convertProc = makeProc(1, 'conversion error');

            spawn.mockImplementationOnce(() => extractProc)
                .mockImplementationOnce(() => convertProc);

            await expect(
                transcribeWithCli('/path/to/video.mp4', { useGpu: false })
            ).rejects.toThrow('Audio processing failed');
        });
    });

    describe('multilingual worker integration', () => {
        let wav;
        let result;

        beforeEach(() => {
            service.whisperPath = '/bin/whisper-cli';
            service.whisperServerPath = '/bin/whisper-server';
            fs.existsSync.mockReturnValue(true);
            wav = Buffer.from('prepared PCM WAV');
            fs.readFileSync.mockReturnValue(wav);
            service.convertAudioToWav = jest.fn().mockResolvedValue(undefined);
            service.extractAudioFromVideo = jest.fn();
            result = { success: true, language: 'mixed', text: 'Привет. Hello.', segments: [] };
            service.multilingualService.transcribe = jest.fn().mockResolvedValue(result);
        });

        it('routes auto transcription through resident workers with one conversion', async () => {
            await expect(service.transcribeFile('/recording.wav', { language: 'auto', model: 'large' })).resolves.toBe(result);
            expect(service.convertAudioToWav).toHaveBeenCalledTimes(1);
            expect(service.multilingualService.transcribe).toHaveBeenCalledWith(wav, expect.objectContaining({
                binary: '/bin/whisper-server', modelPath: expect.stringContaining('ggml-large.bin'),
                tinyModelPath: expect.stringContaining('ggml-tiny.bin'), options: expect.objectContaining({ model: 'large' })
            }));
            expect(spawn).not.toHaveBeenCalled();
            expect(fs.unlinkSync).toHaveBeenCalledWith(expect.stringContaining('multilingual-'));
        });

        it('converts a video directly once', async () => {
            await service.transcribeFile('/call.mp4', { language: 'auto', model: 'large' });
            expect(service.convertAudioToWav).toHaveBeenCalledTimes(1);
            expect(service.extractAudioFromVideo).not.toHaveBeenCalled();
        });

        it('converts a recorded buffer once and removes its temporary input', async () => {
            await service.transcribeBuffer(Buffer.from('recording'), { model: 'large' });
            expect(service.convertAudioToWav).toHaveBeenCalledTimes(1);
            expect(fs.writeFileSync).toHaveBeenCalledWith(expect.stringContaining('.webm'), Buffer.from('recording'));
            expect(fs.unlinkSync).toHaveBeenCalledWith(expect.stringContaining('temp_audio_input_'));
        });

        it('retries a GPU failure on CPU with the same converted audio', async () => {
            service.multilingualService.transcribe.mockRejectedValueOnce(new Error('Metal allocation failed'));
            await expect(service.transcribeFile('/call.wav', { useGpu: true })).resolves.toBe(result);
            expect(service.convertAudioToWav).toHaveBeenCalledTimes(1);
            expect(service.multilingualService.transcribe).toHaveBeenCalledTimes(2);
            expect(service.multilingualService.transcribe.mock.calls[0][0]).toBe(service.multilingualService.transcribe.mock.calls[1][0]);
            expect(service.multilingualService.transcribe.mock.calls[1][1].options.useGpu).toBe(false);
        });

        it('propagates non-GPU errors and cleans converted audio', async () => {
            service.multilingualService.transcribe.mockRejectedValue(new Error('Invalid server response'));
            await expect(service.transcribeFile('/call.wav', {})).rejects.toThrow('Invalid server response');
            expect(service.multilingualService.transcribe).toHaveBeenCalledTimes(1);
            expect(fs.unlinkSync).toHaveBeenCalledWith(expect.stringContaining('multilingual-'));
        });

        it('cleans partial audio after conversion failure', async () => {
            service.convertAudioToWav.mockRejectedValue(new Error('ffmpeg failed'));
            await expect(service.transcribeFile('/call.wav', {})).rejects.toThrow('ffmpeg failed');
            expect(service.multilingualService.transcribe).not.toHaveBeenCalled();
            expect(fs.unlinkSync).toHaveBeenCalledWith(expect.stringContaining('multilingual-'));
        });

        it('reports a missing resident server before conversion', async () => {
            service.whisperServerPath = null;
            await expect(service.transcribeFile('/call.wav', {})).rejects.toThrow('requires whisper-server');
            expect(service.convertAudioToWav).not.toHaveBeenCalled();
        });

        it('honors disabled prompts and explicit context prompts', async () => {
            service.initialPrompt = 'default';
            await service.transcribeFile('/call.wav', { useInitialPrompt: false, initialPrompt: 'ignored' });
            expect(service.multilingualService.transcribe.mock.calls[0][1].options.prompt).toBe('');
            await service.transcribeFile('/call.wav', { useInitialPrompt: false, contextPrompt: 'Acme' });
            expect(service.multilingualService.transcribe.mock.calls[1][1].options.prompt).toBe('Acme');
        });

        it('rejects unsupported formats before conversion', async () => {
            await expect(service.transcribeFile('/call.txt', {})).rejects.toThrow('Unsupported');
            expect(service.convertAudioToWav).not.toHaveBeenCalled();
        });

        it('closes workers during service cleanup', () => {
            const close = jest.spyOn(service.multilingualService, 'close');
            fs.readdirSync.mockReturnValue([]);
            service.cleanup();
            expect(close).toHaveBeenCalledTimes(1);
        });
    });

    describe('transcribeBuffer', () => {
        const jsonOutput = JSON.stringify({
            transcription: [{ offsets: { from: 0, to: 3000 }, text: 'Buffer transcript' }]
        });

        const makeProc = (code = 0, stderrData = '') => {
            const proc = {
                stdout: { on: jest.fn() },
                stderr: { on: jest.fn() },
                on: jest.fn(),
                kill: jest.fn()
            };
            proc.stderr.on.mockImplementation((event, cb) => {
                if (event === 'data' && stderrData) setTimeout(() => cb(Buffer.from(stderrData)), 1);
            });
            proc.on.mockImplementation((event, cb) => {
                if (event === 'close') setTimeout(() => cb(code), 12);
            });
            return proc;
        };

        beforeEach(() => {
            service.whisperPath = '/path/to/whisper-cli';
            fs.existsSync.mockReturnValue(true);
            fs.readdirSync.mockReturnValue(['ggml-base.bin']);
            fs.statSync.mockReturnValue({ size: 100000 });
            fs.readFileSync = jest.fn().mockReturnValue(jsonOutput);
            fs.writeFileSync = jest.fn();
            fs.unlinkSync = jest.fn();
        });

        it('should transcribe audio buffer with GPU acceleration', async () => {
            spawn.mockImplementationOnce(() => makeProc(0))
                .mockImplementationOnce(() => makeProc(0))
                .mockImplementationOnce(() => makeProc(0));

            const audioBuffer = Buffer.from('fake audio data');
            const result = await service.transcribeBuffer(audioBuffer, {
                language: 'en',
                useGpu: true,
                flashAttn: true
            });

            expect(result.success).toBe(true);
            expect(fs.writeFileSync).toHaveBeenCalledWith(
                expect.stringContaining('.webm'),
                audioBuffer
            );
            const whisperArgs = spawn.mock.calls[2][1];
            expect(whisperArgs).toContain('--flash-attn');
        });

        it('should transcribe audio buffer in CPU mode', async () => {
            spawn.mockImplementationOnce(() => makeProc(0))
                .mockImplementationOnce(() => makeProc(0))
                .mockImplementationOnce(() => makeProc(0));

            const result = await service.transcribeBuffer(Buffer.from('audio data'), {
                language: 'en',
                useGpu: false
            });

            expect(result.success).toBe(true);
        });

        it('should throw when WAV conversion fails', async () => {
            spawn.mockImplementationOnce(() => makeProc(1, 'ffmpeg failed'));

            await expect(
                service.transcribeBuffer(Buffer.from('audio'), { language: 'en' })
            ).rejects.toThrow();
        });

        it('should throw when converted WAV is zero bytes', async () => {
            fs.statSync.mockReturnValue({ size: 0 });

            spawn.mockImplementationOnce(() => makeProc(0));

            await expect(
                service.transcribeBuffer(Buffer.from('audio'), { language: 'en' })
            ).rejects.toThrow('empty');
        });

        it('should clean up temp files even when transcription fails', async () => {
            spawn.mockImplementationOnce(() => makeProc(0))
                .mockImplementationOnce(() => makeProc(1));

            try {
                await service.transcribeBuffer(Buffer.from('audio'), {
                    language: 'en',                    useGpu: false
                });
            } catch (e) {
                // Expected to fail
            }

            expect(fs.unlinkSync).toHaveBeenCalled();
        });
    });
    describe('cancellation', () => {
        test('does not start processing when already canceled', async () => {
            const controller = new AbortController();
            controller.abort();
            await expect(service.transcribeFile('/audio.wav', { signal: controller.signal }))
                .rejects.toThrow('Transcription canceled');
            expect(spawn).not.toHaveBeenCalled();
        });

        test('kills audio conversion and cleans temporary files on cancellation', async () => {
            const { EventEmitter } = require('events');
            const controller = new AbortController();
            service.isAvailable = jest.fn().mockReturnValue(true);
            service.findModelPath = jest.fn().mockReturnValue('/model.bin');
            fs.existsSync.mockReturnValue(true);
            spawn.mockImplementation((binary, args, options) => {
                const child = new EventEmitter();
                child.stdout = new EventEmitter();
                child.stderr = new EventEmitter();
                options.signal.addEventListener('abort', () => {
                    child.emit('error', new Error('Aborted'));
                    child.emit('close', null);
                });
                return child;
            });
            const task = service.transcribeFile('/audio.mp3', { language: 'en', signal: controller.signal });
            expect(spawn.mock.calls[0][2]).toMatchObject({ signal: controller.signal, killSignal: 'SIGKILL' });
            controller.abort();
            await expect(task).rejects.toThrow('Aborted');
            expect(fs.unlinkSync).toHaveBeenCalledWith(expect.stringContaining('converted_audio_'));
        });
    });

});
