/**
 * TranscriptionStoreService
 * Saves, indexes, searches, and retrieves transcriptions locally.
 */

const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const config = require('../config');
const ollamaService = require('./ollamaService');

const INDEX_FILE = 'index.json';
const ORIGINAL_VERSION = 'original';
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const RESUME_ID = /^[a-f0-9]{64}$/;

function dateBoundary(value, endOfDay) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(value).getTime();
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(0);
    date.setFullYear(year, month - 1, day);
    date.setHours(...(endOfDay ? [23, 59, 59, 999] : [0, 0, 0, 0]));
    return date.getMonth() === month - 1 && date.getDate() === day ? date.getTime() : NaN;
}

function resultFields(result) {
    const partial = result.partial === true || result.status === 'partial';
    return {
        language: result.language || '',
        model: result.model || '',
        status: partial ? 'partial' : 'complete',
        partial,
        issues: Array.isArray(result.issues) ? result.issues : [],
        resumeId: typeof result.resumeId === 'string' ? result.resumeId : null,
        duration: result.duration ?? null,
        audioDurationSeconds: result.audioDurationSeconds ?? null,
        processingDurationMs: result.processingDurationMs ?? null
    };
}

function recordingExtension(buffer) {
    if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE') return 'wav';
    if (buffer.toString('ascii', 4, 8) === 'ftyp') return 'm4a';
    return 'webm';
}

function wordCount(text) {
    return text.trim().split(/\s+/).filter(Boolean).length;
}

class TranscriptionStoreService {
    constructor() {
        const dataDir = config.get ? config.get('app.dataDirectory') : config.app && config.app.dataDirectory;
        this.transcriptionsDir = path.join(
            dataDir || path.join(process.cwd(), 'data'),
            'transcriptions'
        );
        this._ensureDir();
        this.index = this._loadIndex();
    }

    _ensureDir() {
        if (!fs.existsSync(this.transcriptionsDir)) {
            fs.mkdirSync(this.transcriptionsDir, { recursive: true });
        }
    }

    _indexPath() {
        return path.join(this.transcriptionsDir, INDEX_FILE);
    }

    _loadIndex() {
        const p = this._indexPath();
        if (!fs.existsSync(p)) return [];
        try {
            return JSON.parse(fs.readFileSync(p, 'utf8'));
        } catch {
            return [];
        }
    }

    _saveIndex() {
        const indexPath = this._indexPath();
        const temporaryPath = `${indexPath}.${uuidv4()}.tmp`;
        try {
            fs.writeFileSync(temporaryPath, JSON.stringify(this.index, null, 2), {
                encoding: 'utf8', mode: 0o600, flag: 'wx'
            });
            fs.renameSync(temporaryPath, indexPath);
        } catch (error) {
            try {
                if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
            } catch (cleanupError) {
                if (cleanupError.code !== 'ENOENT') error.cleanupError = cleanupError;
            }
            throw error;
        }
    }

    /**
   * Store a new transcription.
   * @param {string} text - The full transcription text.
   * @param {Object} metadata - Optional metadata: sourceFile, language, duration, model, title.
   * @returns {Promise<Object>} The created index entry.
   */
    async store(text, metadata = {}) {
        this._ensureDir();
        const id = uuidv4();
        const txtPath = path.join(this.transcriptionsDir, `${id}.txt`);
        const extension = Buffer.isBuffer(metadata.recordingAudio) ? recordingExtension(metadata.recordingAudio) : '';
        const recordingPath = extension ? this.recordingPath(id, extension) : '';
        const partial = metadata.partial === true || metadata.status === 'partial';
        const entry = {
            id,
            date: new Date().toISOString(),
            title: metadata.title || `Transcription ${new Date().toLocaleDateString()}`,
            summary: '',
            labels: [],
            sourceFile: metadata.sourceFile || '',
            audioFilePath: recordingPath || metadata.audioFilePath || '',
            ...(recordingPath ? { recordingExtension: extension } : {}),
            language: metadata.language || '',
            duration: metadata.duration || null,
            audioDurationSeconds: metadata.audioDurationSeconds ?? null,
            processingDurationMs: metadata.processingDurationMs ?? null,
            model: metadata.model || '',
            status: partial ? 'partial' : 'complete',
            partial,
            issues: Array.isArray(metadata.issues) ? metadata.issues : [],
            resumeId: typeof metadata.resumeId === 'string' ? metadata.resumeId : null,
            wordCount: wordCount(text),
            filePath: path.join('data', 'transcriptions', `${id}.txt`),
            metaStatus: 'pending',
            metaError: ''
        };

        const createdPaths = [];
        try {
            fs.writeFileSync(txtPath, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
            createdPaths.push(txtPath);
            if (recordingPath) {
                fs.writeFileSync(recordingPath, metadata.recordingAudio, { mode: 0o600, flag: 'wx' });
                createdPaths.push(recordingPath);
            }
            if (metadata.settings || metadata.segments?.length) {
                const original = this._makeVersion(entry, text, { ...entry, ...metadata }, 'original', ORIGINAL_VERSION);
                createdPaths.push(this._writeVersion(id, original));
                entry.versionIds = [ORIGINAL_VERSION];
                entry.primaryVersionId = ORIGINAL_VERSION;
                entry.resumeIds = entry.resumeId ? [entry.resumeId] : [];
            }
            this.index.push(entry);
            this._saveIndex();
        } catch (error) {
            const index = this.index.indexOf(entry);
            if (index >= 0) this.index.splice(index, 1);
            this._removeFiles(createdPaths, error);
            throw error;
        }

        const minimalEntry = { ...entry, issues: [...entry.issues] };
        try {
            const meta = await ollamaService.generateTranscriptionMeta(text);
            entry.summary = meta.summary || '';
            if (entry.summary) entry.summaryVersionId = ORIGINAL_VERSION;
            entry.labels = meta.labels || [];
            if (!entry.titleEdited) entry.title = meta.title || entry.title;
            if (meta.metaFailed) {
                entry.metaStatus = 'failed';
                entry.metaError = meta.metaError || 'Unknown error';
            } else if (meta.metaDisabled) {
                entry.metaStatus = 'disabled';
            } else {
                entry.metaStatus = 'success';
            }
        } catch (err) {
            console.error('generateTranscriptionMeta threw unexpectedly:', err.message);
            entry.metaStatus = 'failed';
            entry.metaError = err.message;
        }

        try {
            this._saveIndex();
        } catch (error) {
            Object.assign(entry, minimalEntry);
            throw error;
        }
        return entry;
    }

    /**
     * List transcriptions, optionally filtered.
     * @param {Object} filters - { query?, dateFrom?, dateTo?, labels? }
     * @returns {Object[]} Matching entries sorted by date descending.
     */
    list(filters = {}) {
        const { query, dateFrom, dateTo, labels } = filters;
        let results = [...this.index];

        if (dateFrom) {
            const from = dateBoundary(dateFrom, false);
            results = results.filter(e => new Date(e.date).getTime() >= from);
        }
        if (dateTo) {
            const to = dateBoundary(dateTo, true);
            results = results.filter(e => new Date(e.date).getTime() <= to);
        }
        if (labels && labels.length > 0) {
            results = results.filter(e =>
                labels.every(l => (e.labels || []).some(label => label.toLowerCase() === l.toLowerCase()))
            );
        }
        if (query && query.trim()) {
            const q = query.trim().toLowerCase();
            results = results.filter(e => {
                const haystack = [
                    e.title,
                    e.summary,
                    e.sourceFile,
                    ...(e.labels || [])
                ].join(' ').toLowerCase();
                return haystack.includes(q) || this._getVersion(e, e.primaryVersionId || ORIGINAL_VERSION).text.toLowerCase().includes(q);
            });
        }

        return results.sort((a, b) => new Date(b.date) - new Date(a.date));
    }

    /**
     * Get a single transcription by id.
     * @param {string} id
     * @returns {Promise<{entry: Object, text: string}|null>}
     */
    async get(id) {
        const entry = this.index.find(e => e.id === id);
        if (!entry) return null;
        return { entry, text: this._getVersion(entry, entry.primaryVersionId || ORIGINAL_VERSION).text };
    }

    recordingPath(id, extension) {
        if (!SAFE_ID.test(id) || !['wav', 'webm', 'm4a'].includes(extension)) throw new Error('Invalid recording reference');
        return path.join(this.transcriptionsDir, `${id}.${extension}`);
    }

    _versionPath(id, versionId) {
        if (!SAFE_ID.test(id) || !SAFE_ID.test(versionId)) throw new Error('Invalid transcript version id');
        return path.join(this.transcriptionsDir, `${id}.${versionId}.version.json`);
    }

    _writeVersion(id, version) {
        const versionPath = this._versionPath(id, version.id);
        fs.writeFileSync(versionPath, JSON.stringify(version), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        return versionPath;
    }

    _removeFiles(paths, originalError) {
        for (const file of paths) {
            try {
                fs.unlinkSync(file);
            } catch (error) {
                if (error.code === 'ENOENT') continue;
                if (!originalError) throw error;
                originalError.cleanupError = error;
            }
        }
    }

    _makeVersion(entry, text, result, kind, id = uuidv4()) {
        return {
            ...resultFields(result),
            id,
            kind,
            date: id === ORIGINAL_VERSION ? entry.date : new Date().toISOString(),
            text,
            settings: result.settings || {},
            segments: Array.isArray(result.segments) ? result.segments : [],
            ...(result.baseVersionId ? { baseVersionId: result.baseVersionId } : {})
        };
    }

    _getVersion(entry, versionId) {
        if (entry.versionIds?.includes(versionId)) {
            return JSON.parse(fs.readFileSync(this._versionPath(entry.id, versionId), 'utf8'));
        }
        if (!entry.versionIds?.length && versionId === ORIGINAL_VERSION) {
            const txtPath = path.join(this.transcriptionsDir, `${entry.id}.txt`);
            const text = fs.existsSync(txtPath) ? fs.readFileSync(txtPath, 'utf8') : '';
            return this._makeVersion(entry, text, entry, 'original', ORIGINAL_VERSION);
        }
        return null;
    }

    getVersion(id, versionId) {
        const entry = this.index.find(item => item.id === id);
        return entry ? this._getVersion(entry, versionId || entry.primaryVersionId || ORIGINAL_VERSION) : null;
    }

    getVersions(id) {
        const entry = this.index.find(item => item.id === id);
        return entry ? (entry.versionIds || [ORIGINAL_VERSION]).map(versionId => this._getVersion(entry, versionId)) : [];
    }

    _primaryChanges(entry, version) {
        return {
            ...resultFields(version),
            primaryVersionId: version.id,
            wordCount: wordCount(version.text),
            ...(entry.summary && !entry.summaryVersionId
                ? { summaryVersionId: entry.primaryVersionId || ORIGINAL_VERSION } : {})
        };
    }

    _appendVersion(entry, version, select = false) {
        const createdPaths = [];
        try {
            if (!entry.versionIds?.length) {
                createdPaths.push(this._writeVersion(entry.id, this._getVersion(entry, ORIGINAL_VERSION)));
            }
            createdPaths.push(this._writeVersion(entry.id, version));
            this._saveChanges(entry, {
                versionIds: [...(entry.versionIds || [ORIGINAL_VERSION]), version.id],
                resumeIds: [...new Set([...(entry.resumeIds || []), entry.resumeId, version.resumeId].filter(Boolean))],
                primaryVersionId: entry.primaryVersionId || ORIGINAL_VERSION,
                ...(select ? this._primaryChanges(entry, version) : {})
            });
            return version;
        } catch (error) {
            this._removeFiles(createdPaths, error);
            throw error;
        }
    }

    addVersion(id, text, result = {}, kind = 'reprocessed', select = false) {
        if (typeof text !== 'string') throw new Error('Transcription did not return text');
        const entry = this.index.find(item => item.id === id);
        if (!entry) throw new Error('Transcription was not found');
        if (kind === 'edited') {
            const base = this._getVersion(entry, result.baseVersionId || entry.primaryVersionId || ORIGINAL_VERSION);
            if (!base) throw new Error('Base transcript version was not found');
            result = { ...base, segments: base.text === text ? base.segments : [], baseVersionId: base.id };
        }
        return this._appendVersion(entry, this._makeVersion(entry, text, result, kind), select);
    }

    selectVersion(id, versionId) {
        const entry = this.index.find(item => item.id === id);
        const version = entry && this._getVersion(entry, versionId);
        if (!version) throw new Error('Transcript version was not found');
        this._saveChanges(entry, this._primaryChanges(entry, version));
        return { entry, text: version.text };
    }

    referencesResumeJob(resumeId, historyId) {
        return this.index.some(entry => entry.resumeIds?.includes(resumeId) ||
            (entry.id !== historyId && entry.resumeId === resumeId));
    }

    getSourcePath(id) {
        const entry = this.index.find(item => item.id === id);
        if (!entry) return '';
        const candidate = entry.recordingExtension ? this.recordingPath(id, entry.recordingExtension) : entry.audioFilePath;
        if (typeof candidate !== 'string' || !path.isAbsolute(candidate) ||
            !/\.(?:wav|mp3|m4a|flac|ogg|mp4|mov|avi|mkv|webm)$/i.test(candidate)) return '';
        try {
            const stats = fs.lstatSync(candidate);
            if (!stats.isFile() || (entry.recordingExtension && typeof process.getuid === 'function' && stats.uid !== process.getuid())) return '';
            const resolved = fs.realpathSync(candidate);
            if (entry.recordingExtension && path.dirname(resolved) !== fs.realpathSync(this.transcriptionsDir)) return '';
            return resolved;
        } catch (error) {
            if (['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) return '';
            throw error;
        }
    }

    getSourceResumeId(id) {
        const entry = this.index.find(item => item.id === id);
        return [entry?.resumeId, ...(entry?.resumeIds || [])].find(resumeId => RESUME_ID.test(resumeId || ''));
    }

    /**
     * Update a transcription's mutable fields (title, labels).
     * @param {string} id
     * @param {Object} changes - { title?, labels? }
     * @returns {Promise<Object|null>} Updated entry or null if not found.
     */
    async update(id, changes = {}) {
        const entry = this.index.find(e => e.id === id);
        if (!entry) return null;
        const title = typeof changes.title === 'string' && changes.title.trim();
        const fields = title ? { title, titleEdited: true } : {};
        if (Array.isArray(changes.labels)) fields.labels = changes.labels;
        return this._saveChanges(entry, fields);
    }

    async saveCallResult(id, text, changes) {
        const entry = this.index.find(item => item.id === id);
        const version = entry && this._getVersion(entry, entry.primaryVersionId || ORIGINAL_VERSION);
        if (!version || version.text !== text) throw new Error('Transcription changed. Refresh the library.');
        if (entry.titleEdited && changes.title !== undefined) changes = { ...changes, title: entry.title };
        if (changes.summary !== undefined) changes = { ...changes, summaryVersionId: version.id };
        return this._saveChanges(entry, changes);
    }

    _saveChanges(entry, changes) {
        const previous = { ...entry };
        Object.assign(entry, changes);
        try {
            this._saveIndex();
        } catch (error) {
            if (!changes.knowledge) this.index[this.index.indexOf(entry)] = previous;
            throw error;
        }
        return entry;
    }

    async updateResult(id, text, metadata = {}) {
        const entry = this.index.find(e => e.id === id);
        if (!entry) return null;
        const primaryVersionId = entry.primaryVersionId || ORIGINAL_VERSION;
        const base = this._getVersion(entry, metadata.expectedPrimaryVersionId || primaryVersionId);
        if (!base) throw new Error('Resume source version was not found');
        const version = this._makeVersion(entry, text, {
            language: base.language,
            model: base.model,
            settings: base.settings,
            baseVersionId: base.id,
            ...metadata
        }, 'resumed');
        const select = !metadata.expectedPrimaryVersionId || metadata.expectedPrimaryVersionId === primaryVersionId;
        this._appendVersion(entry, version, select);
        return entry;
    }

    /**
     * Delete a transcription by id.
     * @param {string} id
     * @returns {Promise<boolean>} True if found and deleted.
     */
    async delete(id) {
        const idx = this.index.findIndex(e => e.id === id);
        if (idx === -1) return false;
        const entry = this.index[idx];
        const files = [path.join(this.transcriptionsDir, `${id}.txt`),
            ...(entry.versionIds || []).map(versionId => this._versionPath(id, versionId))];
        if (entry.recordingExtension) files.push(this.recordingPath(id, entry.recordingExtension));
        this.index.splice(idx, 1);
        try {
            this._saveIndex();
        } catch (error) {
            this.index.splice(idx, 0, entry);
            throw error;
        }
        this._removeFiles(files);
        return true;
    }

    /**
     * Regenerate AI meta (title, summary, labels) for an existing transcription.
     * @param {string} id
     * @returns {Promise<Object|null>} Updated entry or null if not found.
     */
    async regenerateMeta(id) {
        const entry = this.index.find(e => e.id === id);
        if (!entry) return null;
        const versionId = entry.primaryVersionId || ORIGINAL_VERSION;
        if (!entry.versionIds?.length && !fs.existsSync(path.join(this.transcriptionsDir, `${id}.txt`))) return null;
        const { text } = this._getVersion(entry, versionId);

        let meta;
        try {
            meta = await ollamaService.generateTranscriptionMeta(text, undefined, { force: true });
        } catch (err) {
            entry.metaStatus = 'failed';
            entry.metaError = err.message;
            this._saveIndex();
            return entry;
        }

        if (meta.metaDisabled) {
            entry.metaStatus = 'disabled';
            entry.metaError = 'Ollama is disabled in settings';
            this._saveIndex();
            return entry;
        }

        if (meta.metaFailed) {
            entry.metaStatus = 'failed';
            entry.metaError = meta.metaError || 'Unknown error';
            this._saveIndex();
            return entry;
        }

        if ((entry.primaryVersionId || ORIGINAL_VERSION) !== versionId) throw new Error('Primary transcript changed. Please retry.');
        entry.summary = meta.summary || '';
        if (entry.summary) entry.summaryVersionId = versionId;
        entry.labels = meta.labels || [];
        if (!entry.titleEdited) entry.title = meta.title || entry.title || `Transcription ${new Date().toLocaleDateString()}`;
        entry.metaStatus = 'success';
        entry.metaError = '';
        this._saveIndex();
        return entry;
    }

    /**
     * Rebuild the index by scanning *.txt files on disk.
     * Preserves existing metadata for known ids; adds bare entries for unknown files.
     * @returns {Promise<number>} Count of entries in the rebuilt index.
     */
    async reindex() {
        this._ensureDir();
        const files = fs.readdirSync(this.transcriptionsDir).filter(f => f.endsWith('.txt'));
        const existingIds = new Set(this.index.map(entry => entry.id));
        const rebuilt = [...this.index];
        for (const file of files) {
            const id = file.replace(/\.txt$/, '');
            if (!existingIds.has(id)) {
                const txtPath = path.join(this.transcriptionsDir, file);
                const text = fs.readFileSync(txtPath, 'utf8');
                rebuilt.push({
                    id,
                    date: fs.statSync(txtPath).birthtime.toISOString(),
                    title: `Transcription ${id.slice(0, 8)}`,
                    summary: '',
                    labels: [],
                    sourceFile: '',
                    language: '',
                    duration: null,
                    model: '',
                    wordCount: text.trim().split(/\s+/).filter(Boolean).length,
                    filePath: path.join('data', 'transcriptions', file)
                });
            }
        }

        this.index = rebuilt.sort((a, b) => new Date(b.date) - new Date(a.date));
        this._saveIndex();
        return this.index.length;
    }
}

module.exports = TranscriptionStoreService;
