const { JSDOM } = require('jsdom');
const { readWhisperProgress, progressRange } = require('../../src/services/whisper-progress');
const { StatusController } = require('../../src/renderer/controllers/StatusController');
const { FileUploadController } = require('../../src/renderer/controllers/FileUploadController');

test('decodes split Whisper output and ignores other diagnostics and invalid values', () => {
    const report = jest.fn();
    const read = readWhisperProgress(report);
    read(Buffer.from('other progress = 42%\nwhisper_print_progress_callback: prog'));
    read(Buffer.from('ress =   5%\nwhisper_print_progress_callback: progress =  45%\r\n'));
    read(Buffer.from('whisper_print_progress_callback: progress = 120%\n'));
    expect(report.mock.calls).toEqual([[5], [45]]);
});

test('maps decoder progress through both language sections and unequal file chunks', () => {
    const report = jest.fn();
    const chunk = progressRange(report, 240, 300, 300);
    const section = progressRange(chunk, 10, 40, 60);
    section(50, 'decode');
    expect(report.mock.calls[0][0]).toBeCloseTo(100 * 265 / 300);
    expect(report.mock.calls[0][1]).toBe('decode');
});

describe('file progress indicator', () => {
    let dom;
    let status;
    let appState;
    const field = selector => document.querySelector(selector);
    const report = (stage, percentage) => status.updateTranscriptionProgress({ stage, percentage });

    beforeEach(() => {
        jest.useFakeTimers();
        dom = new JSDOM('<div id="file-upload"></div><div id="status-text"></div><div id="upload-progress">' +
            '<span class="progress-file"></span><span class="progress-text"></span><span class="progress-percent"></span>' +
            '<div class="progress-bar"><div class="progress-fill"></div></div>' +
            '<span class="progress-elapsed"></span><span class="progress-remaining"></span></div>');
        global.window = dom.window;
        global.document = window.document;
        appState = { subscribe: jest.fn(), setStatus: jest.fn(), setFileUploadState: jest.fn(), getFileUploadState: () => ({}) };
        status = new StatusController(appState);
    });

    afterEach(() => {
        status.showProgress(false);
        jest.useRealTimers();
        dom.window.close();
        delete global.window;
        delete global.document;
    });

    test('estimates remaining time from decoding speed, excludes warm-up and never moves backwards', () => {
        status.showProgress(true, '/path/to/audio.mp4');
        expect(field('.progress-file').textContent).toBe('audio.mp4');
        report('detect', 0);
        jest.advanceTimersByTime(60000);
        expect(field('.progress-bar').hasAttribute('aria-valuenow')).toBe(false);
        report('decode', 0);
        jest.advanceTimersByTime(5000);
        report('decode', 25);
        expect(field('.progress-remaining').textContent).toBe('Осталось ≈ 0:15');
        jest.advanceTimersByTime(2000);
        expect(field('.progress-elapsed').textContent).toBe('Прошло 1:07');
        expect(field('#status-text').textContent).toContain('Осталось ≈ 0:13');
        report('decode', 10);
        expect(field('.progress-fill').style.width).toBe('25%');
        expect(field('.progress-bar').getAttribute('aria-valuenow')).toBe('25');
        report('save', 100);
        expect(field('.progress-percent').textContent).toBe('99%');
        expect(field('.progress-remaining').textContent).toBe('');
    });

    test('skips cached time in the estimate, resets between files and stops ticking when hidden', () => {
        status.showProgress(true, 'first.wav');
        report('cached', 50);
        jest.advanceTimersByTime(50000);
        report('decode', 50);
        jest.advanceTimersByTime(5000);
        report('decode', 75);
        expect(field('.progress-remaining').textContent).toBe('Осталось ≈ 0:05');
        jest.advanceTimersByTime(6000);
        expect(field('.progress-remaining').textContent).toContain('Уточняем');
        status.showProgress(true, 'second.mp4');
        expect(field('.progress-percent').textContent).toBe('');
        expect(field('.progress-elapsed').textContent).toBe('Прошло 0:00');
        expect(field('.progress-fill').style.width).toBe('0%');
        status.showProgress(false);
        expect(jest.getTimerCount()).toBe(0);
    });

    test('removes the progress listener on cancellation and ignores late events', async () => {
        const unsubscribe = jest.fn();
        let send;
        window.electronAPI = {
            onTranscriptionProgress: callback => { send = callback; return unsubscribe; },
            transcribeFile: async () => {
                send(null, { stage: 'decode', percentage: 33 });
                expect(field('.progress-percent').textContent).toBe('33%');
                return { canceled: true };
            }
        };
        const uploader = Object.assign(Object.create(FileUploadController.prototype), {
            appState, statusController: status, validateFile: () => true
        });
        await uploader.processFile('test.wav');
        appState.setFileUploadState.mockClear();
        send(null, { stage: 'decode', percentage: 44 });
        expect(appState.setFileUploadState).not.toHaveBeenCalled();
        jest.advanceTimersByTime(3000);
        expect(field('.progress-elapsed').textContent).toBe('Прошло 0:00');
        expect(field('#upload-progress').classList.contains('hidden')).toBe(true);
        expect(field('.progress-percent').textContent).toBe('33%');
        expect(unsubscribe).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
    });
});
