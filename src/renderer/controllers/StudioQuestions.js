import { displayTitle, el as element } from './StudioLibrary.js';

const materialLimit = 8;
const turnLimit = 8;
const visibleLimit = 24;

function nameOf(entry) {
    return entry.title || entry.sourceFile || entry.date ? displayTitle(entry) : 'Материал ' + entry.id;
}

export class StudioQuestions {
    constructor(openById) {
        this.root = document.querySelector('#studio-questions-body');
        this.openById = openById;
        this.entries = new Map();
        this.selected = new Set();
        this.turns = [];
        this.running = false;
        if (!this.root) return;
        this.root.innerHTML = `
            <form data-question="form">
                <label>Найти материалы по названию<input data-question="filter" type="search" autocomplete="off"></label>
                <fieldset>
                    <legend>Материалы для запроса</legend>
                    <p data-question="count" aria-live="polite"></p>
                    <ul data-question="selected" hidden></ul>
                    <div class="studio-question-choices" data-question="choices"></div>
                    <p data-question="choiceHint" hidden></p>
                </fieldset>
                <label>Вопрос или что нужно найти<textarea data-question="query" rows="3" maxlength="2000" required></textarea></label>
                <p>Sol (Codex) получит полные тексты основных версий выбранных материалов, этот вопрос и предыдущие вопросы в диалоге.</p>
                <label class="studio-task"><input type="checkbox" data-question="consent">Разрешить отправку в Sol для этого запроса</label>
                <button class="studio-primary" type="submit" data-question="submit" disabled>Спросить Sol</button>
                <button type="button" data-question="reset" hidden>Начать новый диалог</button>
            </form>
            <p data-question="status" role="status" aria-live="polite" hidden></p>
            <section data-question="answers" aria-label="Ответы Sol"></section>`;
        this.nodes = Object.fromEntries([...this.root.querySelectorAll('[data-question]')].map(node => [node.dataset.question, node]));
        const { filter, query, consent, reset, form } = this.nodes;
        filter.addEventListener('input', () => this.renderChoices());
        query.addEventListener('input', () => {
            consent.checked = false;
            this.updateForm();
        });
        consent.addEventListener('change', () => this.updateForm());
        reset.addEventListener('click', () => {
            query.value = '';
            this.resetThread();
            this.updateForm();
            query.focus();
        });
        form.addEventListener('submit', event => {
            event.preventDefault();
            this.ask();
        });
    }

    show(entries) {
        if (!this.root) return;
        this.entries = new Map(entries.map(entry => [entry.id, entry]));
        let removed = false;
        for (const id of this.selected) {
            if (!this.entries.has(id)) {
                this.selected.delete(id);
                removed = true;
            }
        }
        if (removed) this.resetThread();
        this.nodes.consent.checked = false;
        this.renderChoices();
        this.renderSelection();
    }

    status(message = '') {
        this.nodes.status.textContent = message;
        this.nodes.status.hidden = !message;
    }

    renderChoices() {
        const { filter, choices, choiceHint } = this.nodes;
        const search = filter.value.trim().toLocaleLowerCase();
        const matches = [...this.entries.values()].filter(entry => nameOf(entry).toLocaleLowerCase().includes(search));
        choices.replaceChildren(...matches.slice(0, visibleLimit).map(entry => {
            const row = element('div');
            const label = element('label');
            const input = element('input');
            input.type = 'checkbox';
            input.value = entry.id;
            input.checked = this.selected.has(entry.id);
            input.addEventListener('change', () => this.toggle(entry.id, input.checked));
            label.append(input, element('span', nameOf(entry)));
            row.append(label);
            return row;
        }));
        choiceHint.hidden = matches.length > 0 && matches.length <= visibleLimit;
        choiceHint.textContent = matches.length ? 'Показаны первые ' + visibleLimit + ' материалов. Уточните название, если нужного материала нет в списке.' :
            'Материалы не найдены.';
        this.updateForm();
    }

    toggle(id, checked) {
        if (this.running || !this.entries.has(id)) return;
        if (checked && this.selected.size >= materialLimit) return;
        if (checked) this.selected.add(id);
        else this.selected.delete(id);
        this.resetThread();
        this.renderSelection();
    }

    resetThread() {
        this.turns = [];
        this.nodes.answers.replaceChildren();
        this.nodes.consent.checked = false;
        this.status();
    }

    renderSelection() {
        const { count, selected } = this.nodes;
        count.textContent = 'Выбрано ' + this.selected.size + ' из ' + materialLimit + ' материалов';
        selected.hidden = !this.selected.size;
        selected.replaceChildren(...[...this.selected].map(id => {
            const item = element('li');
            const name = nameOf(this.entries.get(id));
            const remove = element('button', 'Убрать');
            remove.type = 'button';
            remove.setAttribute('aria-label', 'Убрать материал «' + name + '»');
            remove.addEventListener('click', () => this.toggle(id, false));
            item.append(element('span', name + ' '), remove);
            return item;
        }));
        this.updateForm();
    }

    updateForm() {
        const { choices, selected, filter, query, consent, submit, reset } = this.nodes;
        const complete = this.turns.length >= turnLimit;
        for (const input of choices.querySelectorAll('input')) {
            input.checked = this.selected.has(input.value);
            input.disabled = this.running || (!input.checked && this.selected.size >= materialLimit);
        }
        for (const button of selected.querySelectorAll('button')) button.disabled = this.running;
        filter.disabled = this.running;
        query.disabled = this.running || complete;
        consent.disabled = this.running || complete || !this.selected.size || !query.value.trim();
        reset.hidden = !this.turns.length;
        reset.disabled = this.running;
        submit.disabled = consent.disabled || !consent.checked;
        submit.textContent = this.running ? 'Sol ищет ответ…' : (this.turns.length ? 'Задать уточнение' : 'Спросить Sol');
    }

    async ask() {
        const { query, consent, submit } = this.nodes;
        if (submit.disabled) return;
        const ids = [...this.selected];
        const question = query.value.trim();
        const turns = this.turns;
        const previousQuestions = turns.map(turn => turn.question);
        this.running = true;
        consent.checked = false;
        this.status('Sol ищет ответ в выбранных материалах…');
        this.updateForm();
        try {
            const { findings } = await window.electronAPI.calls.ask({ ids, question, previousQuestions, confirmed: true });
            if (this.turns !== turns) return;
            turns.push({ question, findings });
            this.renderAnswer(question, findings);
            query.value = '';
            this.status(turns.length >= turnLimit ? 'В этом диалоге уже восемь вопросов. Начните новый диалог.' : 'Можно задать уточнение по тем же материалам.');
        } catch (error) {
            this.status(error.message);
        } finally {
            this.running = false;
            this.updateForm();
        }
    }

    renderAnswer(question, findings) {
        const answer = element('article');
        answer.append(element('h3', question));
        if (!findings.length) answer.append(element('p', 'В выбранных материалах не нашлось подтверждённого ответа.'));
        for (const finding of findings) {
            answer.append(element('p', finding.text));
            for (const { id, quote, partial, versionId } of finding.references) {
                const source = this.entries.get(id);
                if (!source) continue;
                const citation = element('blockquote');
                const open = element('button', nameOf(source));
                open.type = 'button';
                open.addEventListener('click', () => this.openById(id, versionId));
                citation.append(element('p', quote), open);
                if (partial) citation.append(element('small', ' · неполная расшифровка'));
                answer.append(citation);
            }
        }
        this.nodes.answers.prepend(answer);
        answer.scrollIntoView?.({ block: 'nearest' });
    }
}
