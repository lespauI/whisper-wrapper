const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const gigaam = require('../../src/services/gigaamService');

jest.mock('child_process', () => ({ execFile: jest.fn() }));

describe('GigaAM MLX', () => {
    const source = path.resolve(__dirname, '../fixtures/audio/silence_5s.wav');
    const platform = process.platform;
    const arch = process.arch;
    let output;

    beforeEach(() => {
        Object.defineProperty(process, 'platform', { value: 'darwin' });
        Object.defineProperty(process, 'arch', { value: 'arm64' });
        jest.spyOn(fs, 'existsSync').mockReturnValue(true);
        execFile.mockReset();
        output = null;
    });

    afterEach(() => {
        jest.restoreAllMocks();
        Object.defineProperty(process, 'platform', { value: platform });
        Object.defineProperty(process, 'arch', { value: arch });
        if (output) expect(fs.existsSync(output)).toBe(false);
    });

    it('runs only local weights without network, preserves timestamps and removes output', async () => {
        const { signal } = new AbortController();
        const segment = { start: 0.4, end: 2.3, text: 'Тест' };
        execFile.mockImplementation((exe, args, options, done) => {
            expect(exe).toBe('/usr/bin/sandbox-exec');
            expect(args[1]).toContain('(deny network*)');
            expect(args).toContain('--quiet');
            expect(args.at(-1)).toBe(source);
            expect(options.signal).toBe(signal);
            expect(options.env.HF_HUB_OFFLINE).toBe('1');
            for (const flag of ['--model', '--vad-model']) {
                expect(args[args.indexOf(flag) + 1].startsWith(os.homedir() + path.sep)).toBe(true);
            }
            output = args[args.indexOf('--output-dir') + 1];
            fs.writeFileSync(path.join(output, 'silence_5s.json'), JSON.stringify({ segments: [segment] }));
            done(null);
        });
        expect(await gigaam.transcribeFile(source, { signal })).toMatchObject({
            model: 'gigaam-v4', text: 'Тест', segments: [{ id: 0, ...segment }]
        });
    });

    it('does not fetch missing models or launch after cancellation', async () => {
        await expect(gigaam.transcribeFile(source, { signal: AbortSignal.abort() })).rejects.toThrow('canceled');
        fs.existsSync.mockReturnValue(false);
        await expect(gigaam.transcribeFile(source)).rejects.toThrow('setup-gigaam');
        expect(execFile).not.toHaveBeenCalled();
    });

    it('keeps subprocess output out of errors and cleans up', async () => {
        execFile.mockImplementation((exe, args, options, done) => {
            output = args[args.indexOf('--output-dir') + 1];
            const error = new Error('synthetic private output');
            error.stderr = 'RuntimeError: synthetic private output';
            done(error);
        });
        await expect(gigaam.transcribeFile(source)).rejects.toThrow(
            /^GigaAM v4 failed \(RuntimeError\)\. Check ffmpeg and the local MLX installation\.$/
        );
    });

    it('rejects malformed timestamps and cleans up on failure', async () => {
        execFile.mockImplementation((exe, args, options, done) => {
            output = args[args.indexOf('--output-dir') + 1];
            fs.writeFileSync(path.join(output, 'silence_5s.json'), '{"segments":[{"text":"x","start":4,"end":2}]}');
            done(null);
        });
        await expect(gigaam.transcribeFile(source)).rejects.toThrow('Invalid GigaAM');
    });
});
