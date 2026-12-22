const { execFile } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs').promises;

const DEFAULT_CODEX_MODEL = 'gpt-6.2-sol';
const env = { ...process.env, PATH: [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local/bin')].join(path.delimiter) };
const validEffort = value => ['low', 'medium', 'high', 'xhigh', 'max'].includes(value);
const validModel = model => typeof model === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,99}$/.test(model);

function listCodexModels() {
    return new Promise((resolve, reject) => {
        execFile('codex', ['debug', 'models'], { env, timeout: 12000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
            if (error) return reject(new Error('Cannot load models. Check codex login status.'));
            try {
                const models = JSON.parse(stdout).models
                    .filter(item => item.visibility === 'list' && validModel(item.slug))
                    .sort((a, b) => a.priority - b.priority)
                    .map(item => item.slug);
                if (!models.length) throw new Error();
                resolve(models);
            } catch {
                reject(new Error('Codex returned no selectable models.'));
            }
        });
    });
}

async function runCodex(prompt, { model, cwd, timeout = 600000, quick = false, textOnly = false, effort, signal } = {}) {
    signal?.throwIfAborted();
    const args = ['exec', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check', '--sandbox', 'read-only'];
    const selected = model === undefined || model === '' ? DEFAULT_CODEX_MODEL : model;
    if (!validModel(selected)) throw new Error('Invalid Codex model');
    args.push('--model', selected);
    if (effort !== undefined || quick) {
        const level = effort === undefined ? 'low' : effort;
        if (!validEffort(level)) throw new Error('Invalid Codex reasoning effort');
        args.push('-c', 'model_reasoning_effort=' + JSON.stringify(level));
    }
    if (textOnly) {
        args.push('--ignore-rules', '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
            '-c', 'mcp_servers={}', '-c', 'project_doc_max_bytes=0');
        for (const feature of ['shell_tool', 'unified_exec', 'apps', 'browser_use', 'computer_use', 'hooks',
            'plugins', 'goals', 'multi_agent_v2', 'memories']) args.push('--disable', feature);
    }
    args.push('-');
    const directory = cwd || await fs.mkdtemp(path.join(os.tmpdir(), 'whisper-codex-'));
    try {
        signal?.throwIfAborted();
        return await new Promise((resolve, reject) => {
            const child = execFile('codex', args, { cwd: directory, timeout, signal, maxBuffer: 16 * 1024 * 1024, env }, (error, stdout) => {
                if (error?.code === 'ENOENT') return reject(new Error('Install Codex CLI and run codex login.'));
                if (error?.killed) return reject(new Error('Codex timed out. Try again.'));
                if (error || !stdout.trim()) return reject(new Error('Codex failed. Check codex login status, model and connection.'));
                resolve(stdout.trim());
            });
            child.stdin.on('error', () => reject(new Error('Codex could not read the transcript.')));
            child.stdin.end(prompt);
        });
    } finally {
        if (!cwd) await fs.rm(directory, { recursive: true, force: true });
    }
}

module.exports = { DEFAULT_CODEX_MODEL, validModel, validEffort, runCodex, listCodexModels };
