import { byId } from './StudioLibrary.js';

const levels = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra High', max: 'Max' };
const luna = 'gpt-6-luna';

export class StudioProofreading {
    constructor(jobs, onProofread) {
        this.jobs = jobs;
        this.errors = new Map();
        this.model = localStorage.getItem('studio.proofread.model') || luna;
        const effort = localStorage.getItem('studio.proofread.effort');
        this.effort = Object.hasOwn(levels, effort) ? effort : 'xhigh';
        this.controls = {};
        for (const root of document.querySelectorAll('[data-proofread]')) {
            const source = root.dataset.proofread;
            const template = byId('studio-proofread-template').content.cloneNode(true);
            const section = template.querySelector('section');
            if (source === 'library') {
                section.hidden = false;
                root.prepend(section);
            } else {
                root.append(template);
            }
            const checkbox = root.querySelector('input');
            const [model, effort] = root.querySelectorAll('select');
            this.controls[source] = { checkbox, model, effort, warning: root.querySelector('[role=status]') };
            if (checkbox) checkbox.onchange = () => {
                section.hidden = !checkbox.checked;
                if (checkbox.checked && !this.loaded) this.loadModels();
            };
            for (const [value, label] of Object.entries(levels)) effort.add(new Option(label, value));
            model.onchange = () => this.update('model', model.value);
            effort.onchange = () => this.update('effort', effort.value);
        }
        this.setModels([]);
        this.toggle = byId('studio-proofread-toggle');
        this.panel = byId('studio-proofread-panel');
        this.toggle.onclick = () => {
            this.showPanel(this.panel.hidden);
            if (!this.panel.hidden && !this.loaded) this.loadModels();
        };
        byId('studio-proofread-submit').onclick = () => {
            if (this.panel.hidden || !this.saved || this.jobs.has(this.saved.id)) return;
            const { id, versionId } = this.saved;
            this.showPanel(false);
            onProofread(id, { ...this.settings(), primaryVersionId: versionId });
        };
    }

    showPanel(open) {
        this.panel.hidden = !open;
        this.toggle.setAttribute('aria-expanded', String(open));
    }

    update(field, value) {
        this[field] = value;
        localStorage.setItem('studio.proofread.' + field, value);
        for (const control of Object.values(this.controls)) control[field].value = value;
    }

    setModels(models, message = '') {
        for (const control of Object.values(this.controls)) {
            const choices = new Set([luna, this.model, ...models]);
            control.model.replaceChildren(...Array.from(choices, name => new Option(name, name)));
            control.model.value = this.model;
            control.effort.value = this.effort;
            control.warning.textContent = message;
        }
    }

    async loadModels() {
        this.loaded = true;
        try {
            const { models, warning } = await window.electronAPI.calls.models();
            this.setModels(models, warning);
            this.loaded = !warning;
        } catch (error) {
            this.loaded = false;
            this.setModels([], error.message);
        }
    }

    showStatus(id, version) {
        const node = byId('studio-message');
        const job = this.jobs.get(id);
        if (version || id !== this.saved?.id) {
            this.saved = version?.id && !version.partial && version.status !== 'partial' && version.text?.trim()
                ? { id, versionId: version.id } : null;
            this.showPanel(false);
        }
        this.toggle.hidden = !this.saved;
        this.toggle.disabled = !!job;
        if (job) this.showPanel(false);
        node.toggleAttribute('data-busy', !!job);
        node.textContent = job?.message || this.errors.get(id) || '';
        const cancel = byId('studio-cancel-job');
        const actions = { proofread: 'Отменить вычитку', summary: 'Отменить саммари', knowledge: 'Отменить загрузку' };
        cancel.hidden = !actions[job?.kind];
        cancel.disabled = !!job?.stopping;
        cancel.textContent = job?.stopping ? 'Отменяю…' : actions[job?.kind] || '';
    }

    settings() {
        return { model: this.model, effort: this.effort, allowRemote: true };
    }

    snapshot(source) {
        if (this.controls[source].checkbox?.checked) return this.settings();
    }
}
