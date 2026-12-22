import { StudioLibrary, byId, displayTitle, el, button } from './StudioLibrary.js';
import { StudioProfiles } from './StudioProfiles.js';
import { StudioProofreading } from './StudioProofreading.js';
import { StudioAI } from './StudioAI.js';
import { StudioQueue } from './StudioQueue.js';
import { versionPane, versionDescription } from './StudioVersions.js';

function words(text) {
    return Array.from(text.matchAll(/(?:[—–-]\s+)?(?:\[[^\]\n]+\]|\S+)/gu), match => ({
        key: match[0].toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]/gu, ''),
        offset: match.index
    }));
}

function matchingWords(source, target) {
    const maxOccurrences = 32;
    const positions = new Map();
    target.forEach(({ key }, i) => {
        if (!positions.has(key)) positions.set(key, []);
        positions.get(key).push(i);
    });
    const tails = [];
    source.forEach(({ key }, i) => {
        const matches = positions.get(key);
        if (!key || !matches || matches.length > maxOccurrences) return;
        for (let j = matches.length - 1; j >= 0; j--) {
            const index = matches[j];
            let low = 0;
            let high = tails.length;
            while (low < high) {
                const mid = Math.floor((low + high) / 2);
                if (tails[mid].target < index) low = mid + 1;
                else high = mid;
            }
            if (tails[low]?.target !== index) {
                tails[low] = { source: i, target: index, previous: tails[low - 1] };
            }
        }
    });
    const pairs = [];
    for (let pair = tails[tails.length - 1]; pair; pair = pair.previous) pairs.push(pair);
    return pairs.reverse();
}

export function timedSegments(version, versions = []) {
    if (version.segments?.length) return version.segments;
    const byVersion = new Map(versions.map(item => [item.id, item]));
    let base = version;
    while (!base.segments?.length) {
        if (!base.baseVersionId || !byVersion.has(base.baseVersionId)) return [];
        base = byVersion.get(base.baseVersionId);
        byVersion.delete(base.id);
    }
    const target = words(version.text);
    const groups = base.segments.map(segment => words(segment.text));
    const source = groups.flat();
    if (!target.length || !source.length) return [];
    const pairs = matchingWords(source, target);
    if (!pairs.length && version.kind === 'edited') return [];
    pairs.push({ source: source.length, target: target.length });
    let cursor = 0;
    let boundary = 0;
    let offset = 0;
    const segments = [];
    base.segments.forEach(({ start, end }, i) => {
        boundary += groups[i].length;
        while (pairs[cursor].source < boundary) cursor++;
        const left = pairs[cursor - 1];
        const right = pairs[cursor];
        const sourceStart = left ? left.source + 1 : 0;
        const targetStart = left ? left.target + 1 : 0;
        const index = boundary === right.source ? right.target
            : targetStart + Math.round((boundary - sourceStart) * (right.target - targetStart) / (right.source - sourceStart));
        const next = target[index]?.offset ?? version.text.length;
        const text = version.text.slice(offset, next);
        if (text.trim()) segments.push({ start, end, text });
        offset = next;
    });
    return segments;
}

export class Studio extends StudioLibrary {
    constructor(app, library) {
        super(app, library);
        this.profiles = window.studioProfiles = new StudioProfiles();
        this.ai = new StudioAI();
        this.status = app.controllers.status;
        this.proofreading = new StudioProofreading(library.callJobs, (id, options) => {
            this.enqueueProofread(id, 'library', options);
        });
        this.proofreadQueue = Promise.resolve();
        this.queue = new StudioQueue(this);
        this.players = [byId('studio-audio'), byId('audio-player')];
        this.tab = 'library';
        this.panels = { record: false, upload: true, library: window.innerWidth > 1020, transcription: false };
    }

    async start() {
        this.setupLibrary();
        const draft = this.app.controllers.transcription.restoredEdit;
        if (draft && this.app.controllers.transcription.transcriptionState.isDirty) {
            this.editing = draft;
            byId('studio-save-edit').hidden = false;
        }
        byId('studio-questions-open').onclick = async () => {
            this.stopPlayer();
            byId('studio-tasks').hidden = true;
            byId('studio-questions').hidden = false;
            try {
                const { StudioQuestions } = await import('./StudioQuestions.js');
                if (!this.questions) this.questions = new StudioQuestions((id, version) => this.openCitation(id, version));
                const { entries, error } = await this.api.list({});
                if (error) throw new Error(error);
                this.questions.show(entries.filter(entry => entry.wordCount !== 0));
            } catch (error) {
                this.status.showError(error.message);
            }
        };
        byId('studio-questions-close').onclick = () => this.switchTab('library');
        byId('studio-profiles').addEventListener('change', () => this.syncCapture());
        byId('studio-profiles').addEventListener('click', () => this.syncCapture());
        this.app.state.subscribe('tab', ({ tab }) => this.changedTab(tab));
        for (const b of document.querySelectorAll('[data-open]')) b.onclick = () => this.switchTab(b.dataset.open);
        for (const b of document.querySelectorAll('[data-view]')) b.onclick = () => this.view(b.dataset.view);
        byId('studio-toggle').onclick = () => this.inspector(byId('studio-inspector').hidden);
        byId('studio-collapse').onclick = () => this.inspector(false);
        byId('studio-run').onclick = () => this.reprocess();
        byId('studio-cancel-job').onclick = () => this.cancelCallJob();
        byId('studio-edit').onclick = () => this.switchTab('transcription');
        byId('studio-save-edit').onclick = () => this.saveEdit();
        byId('studio-auto').checked = localStorage.getItem('studio.autoSummary') === 'true';
        byId('studio-auto').onchange = e => localStorage.setItem('studio.autoSummary', String(e.target.checked));
        this.app.state.subscribe('recording', changes => {
            if ('isRecording' in changes || 'isPaused' in changes) this.recordingState();
        });
        window.electronAPI.studio?.onControl(action => {
            const controller = this.app.controllers.recording;
            if (action === 'settings') byId('settings-btn').click();
            if (action === 'open') this.app.controllers.fileUpload.selectFile();
            if (action === 'start' || action === 'record-settings') {
                this.switchTab('record');
                if (action === 'start') controller.startRecording();
                else this.inspector(true);
            }
            if (['save', 'txt', 'md'].includes(action)) {
                if (this.tab !== 'transcription') return this.status.updateStatus('Для сохранения откройте текст в редакторе');
                if (action === 'save' && this.editing) return this.saveEdit();
                this.app.controllers.transcription.exportAs(action === 'md' ? 'md' : 'txt');
            }
            if (action === 'stop' && controller.isRecording) controller.stopRecording();
            if (action === 'pause') controller.pauseRecording();
            if (action === 'resume') controller.resumeRecording();
        });
        this.watchStatus();
        byId('capture-mode-select').addEventListener('change', () => this.syncCapture());
        byId('call-watch').addEventListener('change', () => this.watchStatus());
        this.switchTab('library');
        await this.library.load();
        if (this.library.entries.length && !this.library.currentEntryId && this.tab === 'library') {
            await this.open(this.library.entries[0].id);
        }
    }

    syncCapture() {
        const controller = this.app.controllers.recording;
        if (!controller || this.tab !== 'record') return;
        const configured = this.profiles.getCaptureOptions().captureMode;
        const mode = controller.activeCaptureMode || configured || controller.captureMode;
        const field = byId('capture-mode-select');
        field.value = mode;
        field.disabled = controller.isRecording || !!configured;
        field.title = configured ? 'Источник выбран в профиле записи' : '';
        byId('studio-input-label').textContent = mode === 'system' ? 'Система' : 'Микрофон';
        byId('studio-system-meter').hidden = mode !== 'both';
        controller._updateCaptureModeUI(mode);
    }

    watchStatus() {
        byId('studio-watch').textContent = byId('call-watch').checked ? 'Yab · напоминания включены' : 'Whisper · локально';
    }

    recordingState() {
        const { isRecording, isPaused } = this.app.state.getRecordingState();
        const tab = document.querySelector('[data-tab="record"]');
        tab.classList.toggle('live', isRecording);
        tab.textContent = isRecording ? isPaused ? 'Пауза' : 'Идёт запись' : 'Запись';
        this.syncCapture();
        this.updateReprocessState();
        if (isRecording) this.stopPlayer();
        window.electronAPI.studio?.recording(isRecording, isPaused).catch(error => this.status.showError(error.message));
    }

    busyReason() {
        if (this.status.stoppingTranscription) return 'Останавливаю расшифровку…';
        if (this.processing) return 'Создаю версию другого материала…';
        if (this.app.controllers.recording?.isRecording) return 'Идёт запись аудио.';
        if (this.status.transcriptionOperations.size) return 'Идёт расшифровка аудио.';
        return '';
    }

    busy() {
        return !!this.busyReason();
    }

    switchTab(tab) {
        return this.app.controllers.tab.switchTab(tab);
    }

    changedTab(tab) {
        if (this.tab !== tab) this.stopPlayer();
        byId('studio-tasks').hidden = true;
        byId('studio-questions').hidden = true;
        if (tab === 'library' && this.library.currentEntry) this.summary(this.library.currentEntry);
        this.tab = tab;
        this.waitingForEditor = tab === 'transcription' && !!this.library.currentEntryId;
        if (this.waitingForEditor && this.material?.entry.id === this.library.currentEntryId) this.edit();
        this.context();
        this.syncCapture();
    }

    stopPlayer() {
        for (const player of this.players) if (player && !player.paused) player.pause();
    }

    context() {
        const id = this.tab === 'transcription' ? this.editing?.id : this.library.currentEntry?.id;
        const material = this.tab === 'library' || this.tab === 'transcription';
        this.queue.syncTarget();
        if (this.tab !== 'upload') this.profiles.setContext(material ? (id ? 'history:' + id : 'upload') : this.tab);
        this.inspector(this.panels[this.tab] && (!material || !!id), false);
        byId('studio-reprocess').hidden = this.tab !== 'library' || !this.material;
        this.updateReprocessState();
    }

    reprocessBlocker() {
        const id = this.library.currentEntry?.id;
        if (!id) return 'Выберите материал в библиотеке.';
        const job = this.library.callJobs.get(id);
        if (job) return job.message;
        const busy = this.busyReason();
        if (busy) return busy;
        if (!this.material?.canReprocess) return 'Для повтора нужен исходный файл. Его нет на диске или в библиотеке.';
        return '';
    }

    updateReprocessState() {
        const reason = this.reprocessBlocker();
        byId('studio-run').disabled = !!reason;
        byId('studio-explanation').textContent = reason || 'Все предыдущие версии сохранятся.';
        const stop = byId('studio-stop-blocker');
        const job = this.library.callJobs.get(this.library.currentEntry?.id);
        const recording = this.app.controllers.recording;
        stop.hidden = !this.busy() || !!this.status.stoppingTranscription || !!job?.kind;
        stop.onclick = null;
        if (stop.hidden) return;
        if (recording?.isRecording) {
            stop.textContent = 'Завершить запись';
            stop.onclick = () => recording.stopRecording();
        } else {
            stop.textContent = 'Остановить расшифровку';
            stop.onclick = () => this.status.stopTranscription();
        }
    }

    inspector(open, remember = true) {
        if (remember) this.panels[this.tab] = open;
        byId('studio-inspector').hidden = !open;
        byId('studio-toggle').setAttribute('aria-expanded', String(open));
    }

    enqueueFile(path) {
        this.queue.add(path);
    }

    async open(id, view) {
        this.switchTab('library');
        this.nextView = view;
        await this.library.showDetail(id);
    }

    async openCitation(id, version) {
        await this.open(id, 'text');
        if (this.material?.entry.id !== id || this.primary.id === version) return;
        this.view('versions');
        const details = Array.from(byId('studio-versions').querySelectorAll('details')).find(item => item.dataset.version === version);
        if (details) {
            details.open = true;
            details.scrollIntoView({ block: 'center' });
        } else {
            this.status.showError('Версия из ответа больше недоступна');
        }
    }

    clear() {
        this.stopPlayer();
        this.material = null;
        this.ai.setEntry(null);
        this.context();
    }

    detail(result) {
        const { entry, text } = result;
        const same = this.material?.entry.id === entry.id;
        const versions = result.versions?.length ? result.versions : [{ id: 'original', text, model: entry.model }];
        this.material = { ...result, versions };
        this.primary = versions.find(v => v.id === entry.primaryVersionId) || versions[0];
        this.library.detailTitle.textContent = displayTitle(entry);
        byId('studio-source').textContent = 'v' + (versions.indexOf(this.primary) + 1) + ' · ' + (versionDescription(this.primary) || 'Основная версия');
        this.proofreading.showStatus(entry.id, this.primary);
        byId('studio-partial').hidden = !entry.partial && !!text.trim();
        byId('studio-partial').textContent = entry.partial ?
            'Расшифровка неполная. Проверьте пропущенные фрагменты перед использованием.' :
            'Речь не обнаружена. Проверьте звук или попробуйте другую модель.';
        document.querySelector('[data-view="versions"]').textContent = 'Версии · ' + versions.length;
        this.notes(entry);
        this.summary(entry);
        this.transcript(entry);
        if (this.waitingForEditor) this.edit();
        this.context();
        this.ai.setEntry(text.trim() ? entry : null);
        const view = this.nextView || (same && this.currentView) || (entry.summary ? 'summary' : 'text');
        this.view(view, !same || this.currentView !== view);
        this.nextView = null;
        for (const item of this.library.resultsEl.querySelectorAll('.library-result-item')) {
            item.classList.toggle('active', item.dataset.id === entry.id);
        }
    }

    view(name, resetScroll = true) {
        this.currentView = name;
        if (name !== 'text') this.stopPlayer();
        for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', String(b.dataset.view === name));
        for (const panel of document.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== name;
        if (name === 'versions') versionPane(this);
        if (resetScroll) byId('library-tab').scrollTop = 0;
    }

    transcript(entry) {
        const player = byId('studio-audio');
        player.pause();
        player.removeAttribute('src');
        player.hidden = true;
        const path = entry.audioFilePath;
        if (this.material.canReprocess && path && path.startsWith('/') && window.location.protocol === 'file:') {
            player.src = 'file://' + path.split('/').map(encodeURIComponent).join('/');
            player.hidden = false;
            player.onerror = () => { player.hidden = true; };
        }
        const list = byId('studio-segments');
        const segments = timedSegments(this.primary, this.material.versions);
        this.library.detailText.hidden = !!segments.length;
        const nodes = segments.map(segment => {
            const row = el('div', undefined, 'studio-segment');
            const seek = button(this.app.controllers.transcription.formatTimestamp(segment.start), () => {
                if (!player.hidden) {
                    player.currentTime = segment.start;
                    player.play().catch(error => this.status.updateStatus(error.message));
                }
            });
            const content = el('span', segment.text.trim());
            content.style.whiteSpace = 'pre-line';
            if (!this.primary.segments?.length) seek.title = 'Примерное время по исходной расшифровке';
            row.append(seek, content);
            return row;
        });
        list.replaceChildren(...nodes);
        let last = -1;
        player.ontimeupdate = () => {
            const index = segments.findIndex(s => s.start <= player.currentTime && s.end > player.currentTime);
            if (index === last) return;
            nodes[last]?.classList.remove('playing');
            nodes[index]?.classList.add('playing');
            last = index;
        };
    }

    edit() {
        this.waitingForEditor = false;
        const controller = this.app.controllers.transcription;
        const { entry, text } = this.material;
        if (this.editing?.id === entry.id && this.editing.base === this.primary.id) return;
        if (controller.transcriptionState.isDirty && !window.confirm('Открыть выбранный текст и удалить несохранённую правку? Нажмите «Отмена», чтобы продолжить работу с черновиком.')) {
            this.status.updateStatus('В редакторе открыт прежний черновик');
            return;
        }
        if (controller.transcriptionState.isDirty) controller.clearTranscriptionDraft();
        this.editing = { id: entry.id, base: this.primary.id };
        byId('studio-save-edit').hidden = false;
        const segments = timedSegments(this.primary, this.material.versions);
        this.app.state.setTranscriptionState({
            currentText: text, originalText: text, segments, isDirty: false,
            history: [text], historyIndex: 0, partial: !!entry.partial, issues: entry.issues || [],
            status: entry.status, resumeId: entry.resumeId || null, audioDurationSeconds: entry.audioDurationSeconds,
            processingDurationMs: entry.processingDurationMs
        });
        controller.showTranscriptionResult(text, segments, { switchTab: false });
        if (controller.transcriptionState.viewMode === 'timestamped') controller.toggleViewMode();
        byId('transcription-text').focus();
        const player = byId('studio-audio');
        if (!player.hidden) controller.loadAudioFromBlobUrl(player.src);
        else if (entry.audioFilePath) controller.loadAudio(entry.audioFilePath).catch(error => this.status.showError(error.message));
        else controller.hideAudioPlayer();
    }

    async saveEdit() {
        const edit = this.editing;
        const save = byId('studio-save-edit');
        if (!edit || save.disabled) return;
        save.disabled = true;
        const text = byId('transcription-text').value;
        try {
            const result = await this.api.saveVersion(edit.id, text, edit.base);
            if (!result.success) throw new Error(result.error);
            if (this.editing === edit && byId('transcription-text').value === text) {
                const editor = this.app.controllers.transcription;
                editor.transcriptionState.originalText = text;
                editor.transcriptionState.segments = timedSegments(result.version, this.material?.versions);
                if (editor.transcriptionState.segments.length) editor.renderTimestampedSegments(editor.transcriptionState.segments);
                editor.updateToggleButton();
                editor.clearTranscriptionDraft();
                this.editing = { id: edit.id, base: result.version.id };
                await this.open(edit.id, 'versions');
            }
            this.status.updateStatus('Правка сохранена как отдельная версия');
        } catch (error) {
            this.status.showError(error.message);
        } finally {
            save.disabled = false;
        }
    }

    async useVersion(id, versionId) {
        if (this.library.callJobs.has(id)) return this.status.updateStatus(this.library.callJobs.get(id).message);
        try {
            const result = await this.api.selectVersion(id, versionId);
            if (!result?.success) throw new Error(result?.error);
            await this.library.search();
            if (this.library.currentEntryId === id) await this.open(id, 'text');
        } catch (error) {
            this.status.showError(error.message);
        }
    }

    async reprocess() {
        const reason = this.reprocessBlocker();
        if (reason) return this.status.updateStatus(reason);
        const id = this.library.currentEntry.id;
        const settings = this.profiles.getOptions();
        const proofread = this.proofreading.snapshot('reprocess');
        const operation = this.status.beginTranscription();
        if (!operation) return;
        this.processing = true;
        this.proofreading.errors.delete(id);
        this.library.callJobs.set(id, { message: 'Создаю версию…' });
        this.library.updateCallActions();
        this.context();
        this.status.updateStatus('Создаю версию…');
        let version;
        try {
            const result = await this.api.reprocess(id, { settings });
            if (result?.canceled) return;
            if (!result?.success || !result.version?.id) throw new Error(result?.error || 'Ошибка обработки');
            version = result.version;
            if (this.library.currentEntryId === id) {
                this.nextView = 'versions';
                await this.library.showDetail(id);
            }
        } catch (error) {
            this.status.showError(error.message);
            return;
        } finally {
            this.processing = false;
            this.status.endTranscription(operation);
            this.library.callJobs.delete(id);
            this.library.updateCallActions();
            this.context();
        }
        if (version.partial || version.status === 'partial') return this.status.updateStatus('Расшифровка неполная');
        if (!version.text?.trim()) return this.status.updateStatus('Речь не обнаружена');
        this.status.updateStatus('Новая версия готова');
        if (proofread) this.enqueueProofread(id, 'reprocess', { ...proofread, versionId: version.id });
    }

    async completed(id, source, options) {
        try {
            await this.afterSave(id, source, options);
        } catch (error) {
            this.status.showError('Материал сохранён. Не удалось обновить библиотеку. ' + error.message);
        }
    }

    async afterSave(id, source, { summaryRequested, proofread } = {}) {
        await this.library.search();
        const entry = this.library.entries.find(item => item.id === id) || (await this.api.get(id)).entry;
        if (!entry) throw new Error('Материал не найден');
        this.status.updateStatus(entry.partial ? 'Расшифровка неполная' : 'Расшифровка готова');
        if (this.tab === source && (source !== 'upload' || this.queue.items.filter(item => !item.id).length <= 1)) {
            await this.open(id, 'text');
        }
        if (entry.partial) return;
        if (entry.wordCount === 0) {
            this.status.updateStatus('Речь не обнаружена');
            return;
        }
        const finish = () => {
            if (source === 'record' && summaryRequested && byId('studio-auto').checked) {
                this.autoSummary(id);
                return;
            }
            return window.electronAPI.studio?.ready('transcript');
        };
        if (!proofread) return finish();
        this.enqueueProofread(id, source, proofread, finish);
    }

    async cancelCallJob() {
        const id = this.library.currentEntryId;
        const job = this.library.callJobs.get(id);
        if (!job?.kind || job.stopping) return;
        if (job.queued) {
            this.library.callJobs.delete(id);
            this.library.updateCallActions();
            this.status.updateStatus('Вычитка снята с очереди.');
            return;
        }
        job.stopping = true;
        this.library.updateCallActions();
        try {
            const canceled = await window.electronAPI.calls.cancel(id, job.kind);
            if (!canceled && this.library.callJobs.get(id) === job) {
                job.kind = null;
                job.message = 'Обработка завершается. Отмена уже недоступна.';
            }
        } catch (error) {
            job.stopping = false;
            this.status.showError('Не удалось отменить обработку. ' + error.message);
        } finally {
            if (this.library.callJobs.get(id) === job) this.library.updateCallActions();
        }
    }

    enqueueProofread(id, source, proofread, finish) {
        if (source !== 'library' && !this.proofreading.snapshot(source)) return finish?.();
        this.proofreading.errors.delete(id);
        const job = { kind: 'proofread', queued: true, message: 'В очереди на вычитку…' };
        this.library.callJobs.set(id, job);
        this.library.updateCallActions();
        this.proofreadQueue = this.proofreadQueue
            .then(async () => {
                if (this.library.callJobs.get(id) !== job) return;
                const result = await this.runProofread(id, source, proofread, job);
                if (!result?.canceled) return finish?.();
            })
            .catch(error => this.status.showError(error.message));
    }

    async runProofread(id, source, options, job) {
        let unsubscribe;
        try {
            if (source !== 'library' && !this.proofreading.snapshot(source)) return;
            job.queued = false;
            job.message = 'Вычитка · ' + options.model + '…';
            this.library.updateCallActions();
            unsubscribe = window.electronAPI.calls.onProofreadProgress?.(progress => {
                if (progress.id !== id || job.stopping) return;
                job.message = progress.message;
                this.library.updateCallActions();
                if (this.library.currentEntryId === id && this.tab === 'library') this.status.updateStatus(progress.message);
            });
            const result = await window.electronAPI.calls.proofread(id, options);
            if (result?.canceled) {
                this.status.updateStatus('Вычитка отменена. Исходник сохранён.');
                return result;
            }
            await this.library.search();
            if (this.library.currentEntryId === id) await this.library.showDetail(id);
            this.status.updateStatus('Вычитка готова. Исходник сохранён в «Версиях»');
        } catch (error) {
            const reason = error.message.replace(/^Error invoking remote method 'calls:proofread': Error: /, '');
            const message = 'Ошибка вычитки. Исходник сохранён. ' + reason;
            this.proofreading.errors.set(id, message);
            this.status.showError(message);
        } finally {
            unsubscribe?.();
            this.library.callJobs.delete(id);
            this.library.updateCallActions();
        }
    }

    async autoSummary(id) {
        this.status.updateStatus('Создаю саммари…');
        this.library.callJobs.set(id, { kind: 'summary', message: 'Создаю саммари…' });
        this.library.updateCallActions();
        this.results(this.library.entries);
        try {
            const result = await window.electronAPI.calls.summarize(id, localStorage.getItem('codex.summary-model') || undefined);
            if (result?.canceled) return this.status.updateStatus('Создание саммари отменено.');
            await this.library.search();
            if (this.library.currentEntryId === id) {
                this.nextView = 'summary';
                await this.library.showDetail(id);
            }
            this.status.updateStatus('Итоги встречи готовы');
            await window.electronAPI.studio?.ready('summary');
        } catch (error) {
            this.library.callMessages.set(id, error.message);
            this.status.showError('Не удалось создать саммари. ' + error.message);
        } finally {
            this.library.callJobs.delete(id);
            this.library.updateCallActions();
            this.results(this.library.entries);
        }
    }
}
