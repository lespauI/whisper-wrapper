const { JSDOM } = require('jsdom');
const { readFileSync } = require('fs');
const { join } = require('path');

const script = readFileSync(join(__dirname, '../../../src/renderer/controllers/StudioAI.js'), 'utf8');
const settings = {
    versions: [{ id: 'original', kind: 'original' }, { id: 'edited', kind: 'edited', date: '2026-01-03T00:00:00Z' }],
    primary: 'edited',
    models: { codex: 'test-codex', claude: 'test-claude', ollama: 'test:1b' },
    ollamaLocal: true
};
let dom;
let studio;
let api;

function change(control, value) {
    control.value = value;
    control.dispatchEvent(new dom.window.Event('change'));
}

beforeEach(async () => {
    dom = new JSDOM('<div id="studio-ai"></div>', { url: 'http://localhost:3000', runScripts: 'outside-only' });
    dom.window.eval(script.replace('export class StudioAI', 'window.StudioAI = class StudioAI'));
    api = {
        studioSettings: jest.fn().mockResolvedValue(settings),
        studioRun: jest.fn().mockResolvedValue({ text: '<img> Synthetic answer.', date: '2026-01-03T00:00:01Z' })
    };
    studio = new dom.window.StudioAI(undefined, api);
    await studio.setEntry({ id: 'one' });
});

afterEach(() => dom.window.close());

it('requires confirmation for an external provider and runs the selected version only', async () => {
    expect(studio.nodes.version.value).toBe('edited');
    expect(studio.nodes.run.disabled).toBe(true);
    await studio.run();
    expect(api.studioRun).not.toHaveBeenCalled();
    change(studio.nodes.version, 'original');
    studio.nodes.remote.click();
    await studio.run();
    expect(api.studioRun).toHaveBeenCalledWith('one', { provider: 'codex', model: 'test-codex', versionId: 'original',
        prompt: expect.any(String), allowRemote: true });
    expect(studio.nodes.outputs.querySelector('img')).toBeNull();
    expect(studio.nodes.outputs.querySelector('pre').textContent).toBe('<img> Synthetic answer.');
    expect(studio.nodes.remote.checked).toBe(false);
});

it('creates custom templates, revises the prompt and compares outputs with the original provenance', async () => {
    change(studio.nodes.provider, 'ollama');
    expect(studio.nodes.remoteRow.hidden).toBe(true);
    change(studio.nodes.template, 'custom');
    studio.nodes.prompt.value = 'Synthetic revision 1';
    studio.nodes.templateName.value = 'Учебный шаблон';
    studio.nodes.saveTemplate.click();
    await studio.run();
    studio.nodes.prompt.value = 'Synthetic revision 2';
    studio.nodes.saveRevision.click();
    await studio.run();
    const reopened = new dom.window.StudioAI(undefined, api);
    await reopened.setEntry({ id: 'one' });
    change(reopened.nodes.compare, reopened.nodes.compare.options[1].value);
    expect(reopened.nodes.outputs.children).toHaveLength(2);
    expect(reopened.nodes.outputs.textContent).toContain('Редакция шаблона 1');
    expect(reopened.nodes.outputs.textContent).toContain('Редакция шаблона 2');
    expect(reopened.nodes.outputs.textContent).toContain('Synthetic revision 1');
    expect(reopened.nodes.outputs.textContent).toContain('Synthetic revision 2');
    expect(reopened.nodes.outputs.textContent).toContain('Ollama test:1b');
});

it('stores a completed run under its own entry when the selected material changes', async () => {
    let complete;
    api.studioRun.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    studio.nodes.remote.click();
    const run = studio.run();
    await studio.setEntry({ id: 'two' });
    complete({ text: 'Late answer' });
    await run;
    expect(studio.nodes.history.hidden).toBe(true);
    await studio.setEntry({ id: 'one' });
    expect(studio.nodes.history.hidden).toBe(false);
    expect(studio.nodes.outputs.textContent).toContain('Late answer');
});

it('switches to the new primary after a primary change but preserves a manual choice on refresh', async () => {
    change(studio.nodes.version, 'original');
    await studio.setEntry({ id: 'one' });
    expect(studio.nodes.version.value).toBe('original');
    const next = { ...settings, primary: 'third', versions: [...settings.versions, { id: 'third', kind: 'edited' }] };
    api.studioSettings.mockResolvedValue(next);
    await studio.setEntry({ id: 'one', primaryVersionId: 'third' });
    expect(studio.nodes.version.value).toBe('third');
});

it('erases an entry’s history and discards a late result after deletion', async () => {
    studio.nodes.remote.click();
    await studio.run();
    expect(dom.window.localStorage.getItem('whisper.studioAI.history.one')).not.toBeNull();
    let complete;
    api.studioRun.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    studio.nodes.remote.click();
    const pending = studio.run();
    studio.forget('one');
    expect(studio.nodes.history.hidden).toBe(true);
    complete({ text: 'Late answer' });
    await pending;
    expect(dom.window.localStorage.getItem('whisper.studioAI.history.one')).toBeNull();
});
