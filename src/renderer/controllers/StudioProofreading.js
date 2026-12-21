import { byId } from './StudioLibrary.js';

const levels = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra High', max: 'Max' };
const luna = 'gpt-6-luna';

export class StudioProofreading {
    constructor(jobs) {
        this.jobs = jobs;
        this.errors = new Map();
        this.model = localStorage.getItem('studio.proofread.model') || luna;
        const effort = localStorage.getItem('studio.proofread.effort');
        this.effort = Object.hasOwn(levels, effort) ? effort : 'xhigh';
        this.controls = {};
        for (const root of document.querySelectorAll('[data-proofread]')) {
            const source = root.dataset.proofread;
            root.append(byId('studio-proofread-template').content.cloneNode(true));
            const checkbox = root.querySelector('input');
            const [model, effort] = root.querySelectorAll('select');
            this.controls[source] = { checkbox, model, effort, warning: root.querySelector('[role=status]') };
            checkbox.onchange = () => {
                root.querySelector('section').hidden = !checkbox.checked;
                if (checkbox.checked && !this.loaded) this.loadModels();
            };
            for (const [value, label] of Object.entries(levels)) effort.add(new Option(label, value));
            model.onchange = () => this.update('model', model.value);
            effort.onchange = () => this.update('effort', effort.value);
        }
        this.setModels([]);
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

    showStatus(id) {
        const node = byId('studio-message');
        const job = this.jobs.get(id);
        node.toggleAttribute('data-busy', !!job);
        node.textContent = job || this.errors.get(id) || '';
    }

    snapshot(source) {
        if (this.controls[source].checkbox.checked) {
            return { model: this.model, effort: this.effort, allowRemote: true };
        }
    }
}
