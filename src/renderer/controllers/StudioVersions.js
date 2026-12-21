import { byId, button, el } from './StudioLibrary.js';

export function versionDescription(version) {
    const settings = version.settings || {};
    if (version.kind === 'reviewed') return 'Сверка с аудио · отдельные фрагменты';
    if (version.kind === 'proofread') {
        const { model, effort } = settings.proofread;
        return 'Вычитка Codex · ' + model + ' · ' + (effort === 'xhigh' ? 'Extra High' : effort);
    }
    const duration = version.processingDurationMs;
    return [
        version.kind === 'edited' ? 'Ручная правка' : settings.model || version.model,
        settings.language || version.language,
        settings.threads && settings.threads + ' пот.',
        settings.useGpu === undefined ? '' : settings.useGpu ? 'GPU' : 'CPU',
        settings.useInitialPrompt && settings.initialPrompt ? 'Со словарём' : '',
        duration && Math.round(duration / 100) / 10 + ' с',
        version.partial ? 'Неполная' : ''
    ].filter(Boolean).join(' · ');
}

export function versionPane(studio) {
    const { entry, versions } = studio.material;
    const list = byId('studio-versions');
    list.replaceChildren();
    const rows = versions.map((version, index) => {
        const selected = studio.primary.id === version.id;
        const card = el('article');
        const date = new Date(version.date || entry.date).toLocaleString('ru');
        const heading = el('div', undefined, 'studio-row');
        heading.append(el('h3', 'v' + (index + 1) + (selected ? ' · Основная' : '')), el('small', date));
        const text = el('details');
        text.dataset.version = version.id;
        text.append(el('summary', 'Текст и параметры'), el('pre', JSON.stringify(version.settings || {}, null, 2)), el('p', version.text));
        card.append(heading, el('small', versionDescription(version)), el('p', version.text?.slice(0, 200)), text);
        if (!selected) {
            card.append(button('Сделать основной', () => studio.useVersion(entry.id, version.id)));
        }
        return card;
    });
    if (versions.length > 1) {
        const compare = el('details');
        const select = el('select');
        select.setAttribute('aria-label', 'Версия для сравнения');
        versions.forEach((v, i) => {
            if (v !== studio.primary) select.add(new Option('v' + (i + 1) + ' · ' + versionDescription(v), String(i)));
        });
        const pair = el('div', undefined, 'studio-fields');
        const update = () => {
            const other = versions[Number(select.value)];
            pair.replaceChildren(el('p', studio.primary.text), el('p', other.text));
        };
        select.onchange = update;
        compare.append(el('summary', 'Сравнить основную с другой версией'), select, pair);
        compare.ontoggle = () => { if (compare.open) update(); };
        list.append(compare);
    }
    list.append(...rows.reverse());
}
