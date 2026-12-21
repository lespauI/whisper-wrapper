const { JSDOM } = require('jsdom');
const { StudioQuestions } = require('../../../src/renderer/controllers/StudioQuestions');

const entries = Array.from({ length: 10 }, (_, index) => ({ id: 'source-' + index, title: 'Материал ' + index }));
let dom;
let panel;
let openById;
let remote;

function question(text) {
    panel.nodes.query.value = text;
    panel.nodes.query.dispatchEvent(new dom.window.Event('input'));
}

beforeEach(() => {
    dom = new JSDOM('<div id="studio-questions-body"></div>');
    global.document = dom.window.document;
    global.window = dom.window;
    remote = jest.fn().mockResolvedValue({ findings: [{ text: '<img> Synthetic answer', references: [
        { id: entries[1].id, quote: 'Synthetic quote', versionId: 'original' }
    ] }] });
    dom.window.electronAPI = { calls: { ask: remote } };
    openById = jest.fn();
    panel = new StudioQuestions(openById);
    panel.show(entries);
});

afterEach(() => {
    dom.window.close();
    delete global.document;
    delete global.window;
});

it('sends only manually selected IDs after consent, renders plain text and opens the cited material locally', async () => {
    expect(panel.nodes.count.textContent).toContain('0 из 8');
    expect(remote).not.toHaveBeenCalled();
    panel.nodes.choices.querySelectorAll('input')[1].click();
    panel.nodes.choices.querySelectorAll('input')[4].click();
    expect(panel.nodes.count.textContent).toContain('2 из 8');
    expect(panel.nodes.selected.textContent).toContain(entries[1].title);
    expect(panel.nodes.selected.textContent).toContain(entries[4].title);
    question('What happened?');
    await panel.ask();
    expect(remote).not.toHaveBeenCalled();
    panel.nodes.consent.click();
    await panel.ask();
    expect(remote).toHaveBeenLastCalledWith({ ids: [entries[1].id, entries[4].id], question: 'What happened?', previousQuestions: [], confirmed: true });
    expect(panel.nodes.answers.querySelector('img')).toBeNull();
    expect(panel.nodes.answers.textContent).toContain('Synthetic quote');
    panel.nodes.answers.querySelector('blockquote button').click();
    expect(openById).toHaveBeenCalledWith(entries[1].id, 'original');
});

it('requires fresh confirmation for a follow-up, and starts a fresh thread when sources change', async () => {
    panel.nodes.choices.querySelectorAll('input')[1].click();
    question('What happened?');
    panel.nodes.consent.click();
    await panel.ask();
    question('When?');
    await panel.ask();
    expect(remote).toHaveBeenCalledTimes(1);
    panel.nodes.consent.click();
    await panel.ask();
    expect(remote.mock.calls[1][0].previousQuestions).toEqual(['What happened?']);
    panel.nodes.choices.querySelectorAll('input')[4].click();
    expect(panel.nodes.answers.children).toHaveLength(0);
    panel.show(entries.filter(entry => entry.id !== entries[1].id));
    expect(panel.nodes.selected.textContent).not.toContain(entries[1].title);
});

it('limits selection to eight and exposes removable names independently of the filter', () => {
    const choices = [...panel.nodes.choices.querySelectorAll('input')];
    choices.slice(0, 9).forEach(choice => choice.click());
    expect(panel.selected.size).toBe(8);
    expect(choices[8].disabled).toBe(true);
    panel.nodes.filter.value = 'Материал 9';
    panel.nodes.filter.dispatchEvent(new dom.window.Event('input'));
    expect(panel.nodes.choices.querySelectorAll('input')).toHaveLength(1);
    expect(panel.nodes.selected.querySelectorAll('button')).toHaveLength(8);
    panel.nodes.selected.querySelector('button').click();
    expect(panel.selected.size).toBe(7);
    expect(panel.nodes.choices.querySelector('input').disabled).toBe(false);
});
