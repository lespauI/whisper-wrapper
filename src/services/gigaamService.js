const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const run = promisify(execFile);
const model = 'gigaam-v4';
const root = path.join(os.homedir(), 'Library', 'Application Support', 'Whisper Wrapper', 'gigaam-v4-mlx');
const python = path.join(root, 'venv', 'bin', 'python');
const sandbox = '/usr/bin/sandbox-exec';
const setupMessage = 'GigaAM v4 requires Apple Silicon and a local installation. Run bash scripts/setup-gigaam.sh.';

function isInstalled() {
    return process.platform === 'darwin' && process.arch === 'arm64' &&
        [sandbox, python, ...['ready', 'asr/config.json', 'asr/tokenizer.model',
            'asr/weights.safetensors', 'vad/config.json', 'vad/weights.safetensors']
            .map(file => path.join(root, file))].every(file => fs.existsSync(file));
}

function decoderIdentity() {
    return { engine: model, version: fs.readFileSync(path.join(root, 'ready'), 'utf8').trim() };
}

async function transcribeFile(file, { signal } = {}) {
    if (!isInstalled()) throw new Error(setupMessage);
    if (signal?.aborted) throw new Error('Transcription canceled');
    if (!fs.statSync(file).isFile()) throw new Error('Expected a local audio file');
    const output = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'gigaam-'));
    try {
        // Deny network access to the decoder and its ffmpeg child, including on cache misses.
        const args = ['-p', '(version 1)(allow default)(deny network*)', python, '-I',
            '-m', 'gigaam_mlx.transcribe', '--quiet', '--model-type', 'rnnt',
            '--model', path.join(root, 'asr'), '--vad-model', path.join(root, 'vad'),
            '--format', 'json', '--output-dir', output, path.resolve(file)];
        try {
            await run(sandbox, args, {
                signal, killSignal: 'SIGKILL',
                env: { ...process.env, HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1' }
            });
        } catch (error) {
            if (signal?.aborted) throw new Error('Transcription canceled');
            // Never include the command, transcript or raw subprocess output in logs.
            const reason = error.stderr?.match(/^(\w+Error):/m)?.[1] || error.code || error.signal;
            throw new Error(`GigaAM v4 failed (${reason}). Check ffmpeg and the local MLX installation.`);
        }
        const json = path.join(output, path.parse(file).name + '.json');
        // The MLX CLI omits the output file when VAD finds no speech.
        let segments = [];
        if (fs.existsSync(json)) {
            const content = await fs.promises.readFile(json, 'utf8');
            try {
                segments = JSON.parse(content)?.segments;
            } catch {
                // A JSON parser error can contain a fragment of the private transcript.
                throw new Error('Invalid GigaAM v4 JSON output');
            }
        }
        if (!Array.isArray(segments) || !segments.every(s => s && typeof s.text === 'string' &&
            Number.isFinite(s.start) && s.start >= 0 && Number.isFinite(s.end) && s.end >= s.start)) {
            throw new Error('Invalid GigaAM v4 segments');
        }
        return {
            success: true, model, language: 'auto',
            segments: segments.map(({ start, end, text }, id) => ({ id, start, end, text })),
            text: segments.map(s => s.text).join(' ').trim()
        };
    } finally {
        await fs.promises.rm(output, { recursive: true, force: true });
    }
}

module.exports = { model, isInstalled, setupMessage, decoderIdentity, transcribeFile };
