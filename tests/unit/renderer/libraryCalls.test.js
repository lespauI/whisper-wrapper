const { JSDOM } = require('jsdom');
const { readFileSync } = require('fs');
const { join } = require('path');

const renderer = join(__dirname, '../../../src/renderer');
const html = readFileSync(join(renderer, 'index.html'), 'utf8');
const script = readFileSync(join(renderer, 'controllers/libraryController.js'), 'utf8');
let dom;
let calls;
let controller;

beforeEach(async () => {
    dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost:3000' });
    calls = {
        models: jest.fn().mockResolvedValue({ models: ['alpha', 'beta'], configured: 'alpha' }),
        preview: jest.fn().mockResolvedValue('Test transcript'),
        domains: jest.fn().mockResolvedValue([{ id: 'work', title: 'Work' }]),
        save: jest.fn(),
        summarize: jest.fn()
    };
    dom.window.electronAPI = {
        calls,
        transcriptions: {
            get: async id => ({ entry: { id, summary: id, partial: id === 'partial' }, text: 'Example call' }),
            list: async () => ({ entries: [] })
        }
    };
    dom.window.eval(script);
    controller = new dom.window.LibraryController();
    await controller.showDetail('one');
});

afterEach(() => dom.window.close());

it('shows only the summary of the selected call when Codex finishes late', async () => {
    let finish;
    calls.summarize.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const job = controller.processCall('summarize');
    expect(controller.summaryButton.disabled).toBe(true);
    await controller.showDetail('two');
    finish({ id: 'one', title: 'Late title', summary: 'Late result' });
    await job;
    expect(controller.detailSummary.textContent).toBe('two');
    expect(controller.detailTitle.textContent).toBe('two');
    expect(controller.summaryButton.disabled).toBe(false);
});

it('updates the title in the selected card and results, then switches to summary only after rename', async () => {
    const entry = { id: 'one', title: 'Запуск <корзины>', summary: 'Перенесли на пятницу' };
    calls.summarize.mockResolvedValue(entry);
    dom.window.electronAPI.transcriptions.list = async () => ({ entries: [entry] });
    expect(controller.summaryButton.textContent).toContain('Название');
    await controller.processCall('summarize');
    expect(controller.detailTitle.textContent).toBe(entry.title);
    expect(controller.resultsEl.querySelector('.library-result-title').textContent).toBe(entry.title);
    expect(controller.detailSummary.textContent).toBe(entry.summary);
    dom.window.electronAPI.transcriptions.update = async (id, changes) => ({
        success: true, entry: Object.assign(entry, changes, { titleEdited: true })
    });
    controller.renameInput.value = 'Мой заголовок';
    await controller.saveRename();
    expect(controller.summaryButton.textContent).toBe('Саммари · Codex');
    expect(controller.detailTitle.textContent).toBe('Мой заголовок');
    expect(controller.currentEntry.titleEdited).toBe(true);
});

it('waits for domain selection, sends only the call id and context, and shows the saved path', async () => {
    await controller.toggleKnowledge();
    expect(controller.domain.value).toBe('');
    expect(calls.save).not.toHaveBeenCalled();
    controller.domain.value = 'work';
    controller.context.value = ' Friday sync ';
    calls.save.mockResolvedValue({ entry: { id: 'one', knowledge: { path: 'weekly.md' } } });
    await controller.processCall('save');
    expect(calls.save).toHaveBeenCalledWith('one', 'work', 'Friday sync', 'alpha');
    expect(controller.knowledgeButton.disabled).toBe(true);
    expect(controller.callResult.textContent).toBe('weekly.md');
});

it('shows the evidence error without the IPC prefix and keeps the selected domain for retry', async () => {
    await controller.toggleKnowledge();
    controller.domain.value = 'work';
    const reason = 'Codex выбрал всю расшифровку. Повторите сохранение.';
    calls.save.mockRejectedValue(new Error(`Error invoking remote method 'calls:save': Error: ${reason}`));
    await controller.processCall('save');
    expect(controller.callResult.textContent).toBe(reason);
    expect(controller.callForm.classList.contains('hidden')).toBe(false);
    expect(controller.domain.value).toBe('work');
});

it('explains why a short transcript cannot provide excerpts in the local preview', async () => {
    await controller.toggleKnowledge();
    controller.domain.value = 'work';
    controller.knowledgePreview.open = true;
    const reason = 'Текст слишком короткий для отдельной выдержки.';
    calls.preview.mockRejectedValue(new Error(`Error invoking remote method 'calls:preview': Error: ${reason}`));
    await controller.previewCall('save');
    expect(controller.knowledgePreview.querySelector('pre').textContent).toBe(reason);
    expect(calls.save).not.toHaveBeenCalled();
});

it('keeps partial calls out of the vault and shows summary errors for retry', async () => {
    await controller.showDetail('partial');
    expect(controller.knowledgeButton.disabled).toBe(true);
    calls.summarize.mockRejectedValue(new Error('Codex is offline'));
    await controller.processCall('summarize');
    expect(controller.summaryButton.disabled).toBe(false);
    expect(controller.callResult.textContent).toContain('offline');
});

it('remembers the summary model separately and clears the preview on changing calls', async () => {
    controller.summaryModel.value = 'beta';
    controller.summaryModel.dispatchEvent(new dom.window.Event('change'));
    expect(dom.window.localStorage.getItem('codex.summary-model')).toBe('beta');
    expect(controller.knowledgeModel.value).toBe('alpha');
    controller.summaryPreview.open = true;
    await controller.previewCall('summarize');
    expect(controller.summaryPreview.querySelector('pre').textContent).toBe('Test transcript');
    expect(calls.summarize).not.toHaveBeenCalled();
    calls.summarize.mockResolvedValue({ id: 'one', summary: 'Test' });
    await controller.processCall('summarize');
    expect(calls.summarize).toHaveBeenCalledWith('one', 'beta');
    await controller.showDetail('two');
    expect(controller.summaryPreview.open).toBe(false);
    expect(controller.summaryPreview.querySelector('pre').textContent).toBe('');
});

it('refreshes knowledge preview only with the selected domain and current context', async () => {
    await controller.toggleKnowledge();
    controller.knowledgePreview.open = true;
    await controller.previewCall('save');
    expect(calls.preview).not.toHaveBeenCalled();
    controller.domain.value = 'work';
    controller.context.value = 'Monday';
    await controller.previewCall('save');
    expect(calls.preview).toHaveBeenCalledWith('one', 'save', 'work', 'Monday');
    controller.context.dispatchEvent(new dom.window.Event('input'));
    expect(controller.knowledgePreview.open).toBe(false);
    expect(calls.save).not.toHaveBeenCalled();
});

it('keeps an explicit summary selection and defaults the vault to Sol offline', async () => {
    dom.window.localStorage.setItem('codex.summary-model', 'beta');
    controller.modelsLoaded = false;
    calls.models.mockResolvedValue({ configured: 'gpt-6.2-sol', models: [], warning: 'Offline' });
    await controller.loadCallModels();
    expect(controller.summaryModel.value).toBe('beta');
    expect(controller.knowledgeModel.value).toBe('gpt-6.2-sol');
    expect(controller.summaryButton.disabled).toBe(false);
});

it('displays call titles and ids as plain data in the context picker', () => {
    const item = { id: 'one" title="other', title: '<b>My call</b>' };
    controller.entries = [item];
    controller.populateContextList();
    const list = controller.notesContextListInner;
    expect(list.querySelector('input').value).toBe(item.id);
    expect(list.querySelector('.meeting-notes-context-title').textContent).toBe(item.title);
});

it('ignores late notes generated for a different call', async () => {
    const notes = { notes: 'Current notes' };
    dom.window.electronAPI.meetingNotes = {
        generate: async () => ({ success: true, notes: { notes: 'Previous notes' } }),
        get: async () => ({ notes })
    };
    const pending = controller.generateMeetingNotes();
    await controller.showDetail('two');
    await pending;
    expect(controller.notesContent.textContent).toContain('Current notes');
});

it('disables a second upload when a committed note has a library warning', async () => {
    await controller.toggleKnowledge();
    controller.domain.value = 'work';
    calls.save.mockResolvedValue({ entry: { id: 'one', knowledge: { path: 'weekly.md' } }, warning: 'Disk full' });
    await controller.processCall('save');
    expect(controller.knowledgeButton.disabled).toBe(true);
    expect(controller.callForm.classList.contains('hidden')).toBe(true);
    expect(controller.callResult.textContent).toContain('weekly.md · Disk full');
});

it('prevents a concurrent metadata refresh from overwriting a Codex summary', async () => {
    const regenerate = jest.fn();
    dom.window.electronAPI.transcriptions.regenerateMeta = regenerate;
    calls.summarize.mockResolvedValue({ id: 'one', summary: 'Updated' });
    const job = controller.processCall('summarize');
    expect(controller.regenerateBtn.disabled).toBe(true);
    await controller.regenerateMeta();
    await job;
    expect(regenerate).not.toHaveBeenCalled();
    expect(controller.regenerateBtn.disabled).toBe(false);
});
