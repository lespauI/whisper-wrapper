/**
 * Unit tests for TranscriptionStoreService
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

jest.mock('../../../src/config', () => {
  const tmpDir = require('os').tmpdir();
  return {
    get: jest.fn((key) => {
      if (key === 'app.dataDirectory') return require('path').join(tmpDir, 'tss-test-data');
      return undefined;
    })
  };
});

jest.mock('../../../src/services/ollamaService', () => ({
  generateTranscriptionMeta: jest.fn().mockResolvedValue({
    title: 'Test Title',
    summary: 'Test summary.',
    labels: ['test', 'unit']
  })
}));

const ollamaService = require('../../../src/services/ollamaService');
const TranscriptionStoreService = require('../../../src/services/transcriptionStoreService');

describe('TranscriptionStoreService', () => {
  let service;
  let testDataDir;

  beforeEach(() => {
    jest.clearAllMocks();
    testDataDir = path.join(os.tmpdir(), 'tss-test-data', 'transcriptions');
    if (fs.existsSync(testDataDir)) {
      fs.rmSync(testDataDir, { recursive: true });
    }
    service = new TranscriptionStoreService();
  });

  afterEach(() => {
    if (fs.existsSync(testDataDir)) {
      fs.rmSync(testDataDir, { recursive: true });
    }
  });

  describe('store()', () => {
    it('saves a .txt file and updates index.json', async () => {
      const entry = await service.store('Hello world transcription', { sourceFile: 'audio.wav' });

      expect(entry.id).toBeDefined();
      expect(entry.summary).toBe('Test summary.');
      expect(entry.labels).toEqual(['test', 'unit']);
      expect(entry.wordCount).toBe(3);
      expect(entry.metaStatus).toBe('success');
      expect(entry.title).toBe('Test Title');

      const txtPath = path.join(testDataDir, `${entry.id}.txt`);
      expect(fs.existsSync(txtPath)).toBe(true);
      expect(fs.readFileSync(txtPath, 'utf8')).toBe('Hello world transcription');

      const indexPath = path.join(testDataDir, 'index.json');
      const idx = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      expect(idx).toHaveLength(1);
      expect(idx[0].id).toBe(entry.id);
    });

    it('stores transcription even when Ollama fails (graceful fallback)', async () => {
      ollamaService.generateTranscriptionMeta.mockRejectedValueOnce(new Error('Ollama down'));

      const entry = await service.store('Some text', {});

      expect(entry.id).toBeDefined();
      expect(entry.summary).toBe('');
      expect(entry.labels).toEqual([]);
      expect(entry.metaStatus).toBe('failed');
      expect(entry.metaError).toBe('Ollama down');

      const txtPath = path.join(testDataDir, `${entry.id}.txt`);
      expect(fs.existsSync(txtPath)).toBe(true);
    });

    it('stores transcription with metaFailed flag from ollamaService', async () => {
      ollamaService.generateTranscriptionMeta.mockResolvedValueOnce({
        title: '', summary: '', labels: [], metaFailed: true, metaError: 'Request failed with status code 404'
      });

      const entry = await service.store('Some text', {});

      expect(entry.metaStatus).toBe('failed');
      expect(entry.metaError).toBe('Request failed with status code 404');
    });

    it('uses meta-generated title as primary title', async () => {
      const entry = await service.store('Text', { sourceFile: 'audio.wav' });
      expect(entry.title).toBe('Test Title');
    });

    it('falls back to timestamp when meta title is empty', async () => {
      ollamaService.generateTranscriptionMeta.mockResolvedValueOnce({
        title: '', summary: 'sum', labels: []
      });
      const entry = await service.store('Text', { sourceFile: '/path/to/meeting.wav' });
      expect(entry.title).toMatch(/^Transcription /);
    });

    it('falls back to timestamp when meta generation fails', async () => {
      ollamaService.generateTranscriptionMeta.mockRejectedValueOnce(new Error('Ollama down'));
      const entry = await service.store('Text', { sourceFile: 'file.wav' });
      expect(entry.title).toMatch(/^Transcription /);
    });

    it('sets metaStatus to disabled when Ollama is disabled', async () => {
      ollamaService.generateTranscriptionMeta.mockResolvedValueOnce({
        title: '', summary: '', labels: [], metaDisabled: true
      });
      const entry = await service.store('Some text', {});
      expect(entry.metaStatus).toBe('disabled');
    });

    it('stores audioFilePath in the index entry', async () => {
      const entry = await service.store('Audio path test', {
        sourceFile: 'recording.wav',
        audioFilePath: '/Users/test/recordings/recording.wav'
      });

      expect(entry.audioFilePath).toBe('/Users/test/recordings/recording.wav');

      const indexPath = path.join(testDataDir, 'index.json');
      const idx = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      expect(idx[0].audioFilePath).toBe('/Users/test/recordings/recording.wav');
    });

    it('stores empty audioFilePath when not provided', async () => {
      const entry = await service.store('No audio path', { sourceFile: 'file.wav' });
      expect(entry.audioFilePath).toBe('');
    });

    it('persists partial status and resume data before generating metadata', async () => {
      let finishMetadata;
      ollamaService.generateTranscriptionMeta.mockReturnValueOnce(new Promise(resolve => {
        finishMetadata = resolve;
      }));
      const pending = service.store('Saved partial text', {
        status: 'partial',
        partial: true,
        issues: [{ code: 'decoder_recovery_failed', start: 12, end: 20 }],
        resumeId: 'a'.repeat(64),
        audioDurationSeconds: 95.25,
        processingDurationMs: 14000
      });

      const persisted = JSON.parse(fs.readFileSync(path.join(testDataDir, 'index.json'), 'utf8'))[0];
      expect(persisted).toMatchObject({
        status: 'partial',
        partial: true,
        resumeId: 'a'.repeat(64),
        audioDurationSeconds: 95.25,
        processingDurationMs: 14000,
        metaStatus: 'pending'
      });
      expect(persisted.issues).toEqual([{ code: 'decoder_recovery_failed', start: 12, end: 20 }]);

      finishMetadata({ title: 'Recovered title', summary: 'Summary', labels: ['review'] });
      const entry = await pending;
      expect(entry).toMatchObject({ status: 'partial', resumeId: 'a'.repeat(64), metaStatus: 'success' });
      await expect(service.get(entry.id)).resolves.toMatchObject({
        entry: { partial: true, status: 'partial', resumeId: 'a'.repeat(64) },
        text: 'Saved partial text'
      });
    });

    it('replaces a resumed transcription before its checkpoint source is removed', async () => {
      const resumeId = 'c'.repeat(64);
      const entry = await service.store('Partial words', { partial: true, resumeId });

      const updated = await service.updateResult(entry.id, 'Complete words', {
        status: 'complete',
        partial: false,
        issues: [],
        resumeId,
        audioDurationSeconds: 120,
        processingDurationMs: 45000
      });

      expect(updated).toMatchObject({
        status: 'complete',
        partial: false,
        resumeId,
        audioDurationSeconds: 120,
        processingDurationMs: 45000,
        wordCount: 2
      });
      await expect(service.get(entry.id)).resolves.toMatchObject({ text: 'Complete words' });
    });

    it('removes the text file and in-memory entry when the index cannot be replaced', async () => {
      const rename = jest.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
        throw new Error('index write failed');
      });

      await expect(service.store('Unindexed text', {})).rejects.toThrow('index write failed');
      expect(service.list()).toHaveLength(0);
      expect(fs.readdirSync(testDataDir).filter(file => file.endsWith('.txt') || file.endsWith('.tmp'))).toEqual([]);
      rename.mockRestore();
    });
  });

  describe('list()', () => {
    let e1, e2, e3;

    beforeEach(async () => {
      ollamaService.generateTranscriptionMeta
        .mockResolvedValueOnce({ title: 'Alpha Title', summary: 'Alpha summary', labels: ['alpha', 'meeting'] })
        .mockResolvedValueOnce({ title: 'Beta Title', summary: 'Beta summary', labels: ['beta'] })
        .mockResolvedValueOnce({ title: 'Gamma Title', summary: 'Gamma summary', labels: ['alpha', 'beta'] });

      e1 = await service.store('alpha text content', { title: 'Alpha', sourceFile: 'alpha.wav' });
      e2 = await service.store('beta text content', { title: 'Beta', sourceFile: 'beta.wav' });
      e3 = await service.store('gamma text content', { title: 'Gamma', sourceFile: 'gamma.wav' });
    });

    it('returns all entries sorted by date descending with no filters', () => {
      const results = service.list();
      expect(results).toHaveLength(3);
      const ids = results.map(r => r.id);
      expect(ids).toContain(e1.id);
      expect(ids).toContain(e2.id);
      expect(ids).toContain(e3.id);
      for (let i = 0; i < results.length - 1; i++) {
        expect(new Date(results[i].date).getTime()).toBeGreaterThanOrEqual(new Date(results[i + 1].date).getTime());
      }
    });

    it('filters by query string (matches title)', () => {
      const results = service.list({ query: 'alpha.wav' });
      expect(results).toHaveLength(1);
      expect(results[0].id).toBe(e1.id);
    });

    it('filters by query string (matches summary)', () => {
      const results = service.list({ query: 'Beta summary' });
      expect(results).toHaveLength(1);
      expect(results[0].id).toBe(e2.id);
    });

    it('filters by label', () => {
      const results = service.list({ labels: ['alpha'] });
      expect(results).toHaveLength(2);
      const ids = results.map(r => r.id);
      expect(ids).toContain(e1.id);
      expect(ids).toContain(e3.id);
    });

    it('filters by multiple labels (AND logic)', () => {
      const results = service.list({ labels: ['alpha', 'beta'] });
      expect(results).toHaveLength(1);
      expect(results[0].id).toBe(e3.id);
    });

    it('filters by dateFrom and dateTo', async () => {
      const before = new Date(Date.now() - 2000).toISOString();
      const after = new Date(Date.now() + 2000).toISOString();
      const results = service.list({ dateFrom: before, dateTo: after });
      expect(results).toHaveLength(3);
    });

    it('returns empty array when nothing matches', () => {
      const results = service.list({ query: 'nonexistent_xyz' });
      expect(results).toHaveLength(0);
    });
  });

  describe('get()', () => {
    it('returns entry and text for a valid id', async () => {
      const entry = await service.store('Full content here', {});
      const result = await service.get(entry.id);
      expect(result).not.toBeNull();
      expect(result.entry.id).toBe(entry.id);
      expect(result.text).toBe('Full content here');
    });

    it('returns null for unknown id', async () => {
      const result = await service.get('non-existent-id');
      expect(result).toBeNull();
    });
  });

  it('keeps committed vault links in memory on index failure but rolls back unsaved summaries', async () => {
    const { id } = await service.store('Text');
    const before = (await service.get(id)).entry.summary;
    service._saveIndex = jest.fn(() => { throw new Error('Disk full'); });
    await expect(service.saveCallResult(id, 'Text', { summary: 'New' })).rejects.toThrow('Disk full');
    expect((await service.get(id)).entry.summary).toBe(before);
    const knowledge = { path: 'saved.md' };
    await expect(service.saveCallResult(id, 'Text', { knowledge })).rejects.toThrow('Disk full');
    expect((await service.get(id)).entry.knowledge).toEqual(knowledge);
    await expect(service.saveCallResult(id, 'Other', { summary: 'New' })).rejects.toThrow('changed');
  });

  describe('delete()', () => {
    it('removes the txt file and index entry', async () => {
      const entry = await service.store('Delete me', {});
      const txtPath = path.join(testDataDir, `${entry.id}.txt`);
      expect(fs.existsSync(txtPath)).toBe(true);

      const deleted = await service.delete(entry.id);
      expect(deleted).toBe(true);
      expect(fs.existsSync(txtPath)).toBe(false);
      expect(service.list()).toHaveLength(0);
    });

    it('returns false for unknown id', async () => {
      const deleted = await service.delete('does-not-exist');
      expect(deleted).toBe(false);
    });
  });

  describe('update()', () => {
    it('updates the title of an existing entry', async () => {
      const entry = await service.store('Some text', { title: 'Old Title' });
      const updated = await service.update(entry.id, { title: 'New Title' });

      expect(updated).not.toBeNull();
      expect(updated.title).toBe('New Title');

      const indexPath = path.join(testDataDir, 'index.json');
      const idx = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      expect(idx[0].title).toBe('New Title');
    });

    it('protects a manually saved title across restarts, summaries, metadata refresh and resume', async () => {
      const { id } = await service.store('Text');
      await service.update(id, { title: 'My title' });
      const reopened = new TranscriptionStoreService();
      const entry = await reopened.saveCallResult(id, 'Text', { title: 'Late AI title', summary: 'New summary' });
      expect(entry).toMatchObject({ title: 'My title', titleEdited: true, summary: 'New summary' });
      expect((await reopened.regenerateMeta(id)).title).toBe('My title');
      expect((await reopened.updateResult(id, 'Full text')).title).toBe('My title');
      expect((await new TranscriptionStoreService().get(id)).entry.title).toBe('My title');
    });

    it('keeps auto titles editable by Codex after label updates or blank rename attempts', async () => {
      const { id } = await service.store('Text');
      await service.update(id, { labels: ['keep'], title: '   ' });
      await service.saveCallResult(id, 'Text', { title: 'First', summary: 'One' });
      await service.saveCallResult(id, 'Text', { title: 'Second', summary: 'Two' });
      expect((await new TranscriptionStoreService().get(id)).entry)
        .toMatchObject({ title: 'Second', summary: 'Two', labels: ['keep'] });
    });

    it('does not lock a title when saving a rename fails', async () => {
      const { id } = await service.store('Text');
      jest.spyOn(service, '_saveIndex').mockImplementationOnce(() => { throw new Error('Disk full'); });
      await expect(service.update(id, { title: 'Failed edit' })).rejects.toThrow('Disk full');
      expect((await service.saveCallResult(id, 'Text', { title: 'Generated' })).title).toBe('Generated');
    });

    it('updates the labels of an existing entry', async () => {
      const entry = await service.store('Some text', {});
      const updated = await service.update(entry.id, { labels: ['foo', 'bar'] });

      expect(updated.labels).toEqual(['foo', 'bar']);

      const indexPath = path.join(testDataDir, 'index.json');
      const idx = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      expect(idx[0].labels).toEqual(['foo', 'bar']);
    });

    it('updates both title and labels together', async () => {
      const entry = await service.store('Some text', { title: 'Original' });
      const updated = await service.update(entry.id, { title: 'Renamed', labels: ['x'] });

      expect(updated.title).toBe('Renamed');
      expect(updated.labels).toEqual(['x']);
    });

    it('ignores whitespace-only title and keeps the original', async () => {
      const entry = await service.store('Some text', {});
      expect(entry.title).toBe('Test Title');
      const updated = await service.update(entry.id, { title: '   ' });

      expect(updated.title).toBe('Test Title');
    });

    it('ignores labels if value is not an array', async () => {
      const entry = await service.store('Some text', {});
      const originalLabels = [...entry.labels];
      const updated = await service.update(entry.id, { labels: 'not-an-array' });

      expect(updated.labels).toEqual(originalLabels);
    });

    it('returns null for an unknown id', async () => {
      const result = await service.update('non-existent-id', { title: 'X' });
      expect(result).toBeNull();
    });

    it('does not modify the txt content file', async () => {
      const entry = await service.store('Original text', {});
      const txtPath = path.join(testDataDir, `${entry.id}.txt`);
      await service.update(entry.id, { title: 'New Title' });

      expect(fs.readFileSync(txtPath, 'utf8')).toBe('Original text');
    });
  });

  describe('regenerateMeta()', () => {
    it('regenerates meta successfully and updates entry', async () => {
      ollamaService.generateTranscriptionMeta.mockResolvedValueOnce({
        title: 'Old', summary: '', labels: [], metaFailed: true, metaError: 'fail'
      });
      const entry = await service.store('Some text for regen', {});
      expect(entry.metaStatus).toBe('failed');

      ollamaService.generateTranscriptionMeta.mockResolvedValueOnce({
        title: 'New AI Title', summary: 'New summary', labels: ['new']
      });
      const updated = await service.regenerateMeta(entry.id);
      expect(updated.metaStatus).toBe('success');
      expect(updated.title).toBe('New AI Title');
      expect(updated.summary).toBe('New summary');
      expect(updated.labels).toEqual(['new']);
    });

    it('returns null for unknown id', async () => {
      const result = await service.regenerateMeta('non-existent-id');
      expect(result).toBeNull();
    });

    it('sets metaStatus to failed when regeneration fails', async () => {
      const entry = await service.store('Some text', {});

      ollamaService.generateTranscriptionMeta.mockResolvedValueOnce({
        title: '', summary: '', labels: [], metaFailed: true, metaError: 'Ollama 404'
      });
      const updated = await service.regenerateMeta(entry.id);
      expect(updated.metaStatus).toBe('failed');
      expect(updated.metaError).toBe('Ollama 404');
    });

    it('sets metaStatus to failed when generateTranscriptionMeta throws', async () => {
      const entry = await service.store('Some text for throw test', {});

      ollamaService.generateTranscriptionMeta.mockRejectedValueOnce(new Error('ECONNREFUSED'));
      const updated = await service.regenerateMeta(entry.id);
      expect(updated.metaStatus).toBe('failed');
      expect(updated.metaError).toBe('ECONNREFUSED');
    });

    it('returns null when txt file is missing on disk', async () => {
      const entry = await service.store('Will remove file', {});
      const txtPath = path.join(testDataDir, `${entry.id}.txt`);
      fs.unlinkSync(txtPath);

      const result = await service.regenerateMeta(entry.id);
      expect(result).toBeNull();
    });

    it('preserves existing title when meta returns empty title on regeneration', async () => {
      ollamaService.generateTranscriptionMeta.mockResolvedValueOnce({
        title: 'Original AI Title', summary: 'Original', labels: ['orig']
      });
      const entry = await service.store('Text for title test', {});
      expect(entry.title).toBe('Original AI Title');

      ollamaService.generateTranscriptionMeta.mockResolvedValueOnce({
        title: '', summary: 'New summary', labels: ['new']
      });
      const updated = await service.regenerateMeta(entry.id);
      expect(updated.title).toBe('Original AI Title');
      expect(updated.summary).toBe('New summary');
      expect(updated.labels).toEqual(['new']);
      expect(updated.metaStatus).toBe('success');
    });
  });

  describe('Studio versions', () => {
    it('retains the original recording and version after reopening and reindexing', async () => {
      const audio = Buffer.from('RIFF1234WAVE synthetic payload');
      const entry = await service.store('Original text', {
        recordingAudio: audio,
        settings: { model: 'base' },
        segments: [{ start: 0, end: 1, text: 'Original text' }]
      });
      await service.update(entry.id, { title: 'Edited title', labels: ['office'] });
      const version = service.addVersion(entry.id, 'Reviewed text', { settings: { model: 'tiny' } });
      service.selectVersion(entry.id, version.id);
      fs.unlinkSync(path.join(testDataDir, `${entry.id}.txt`));
      const reopened = new TranscriptionStoreService();
      expect(await reopened.reindex()).toBe(1);
      expect(await reopened.get(entry.id)).toMatchObject({ text: 'Reviewed text', entry: {
        title: 'Edited title', labels: ['office'], summary: 'Test summary.', summaryVersionId: 'original'
      } });
      expect(reopened.getVersion(entry.id, 'original')).toMatchObject({
        text: 'Original text', segments: [{ start: 0, end: 1, text: 'Original text' }], settings: { model: 'base' }
      });
      const recordingPath = reopened.getSourcePath(entry.id);
      expect(path.extname(recordingPath)).toBe('.wav');
      expect(fs.readFileSync(recordingPath)).toEqual(audio);
      await reopened.delete(entry.id);
      expect(fs.existsSync(recordingPath)).toBe(false);
      expect(reopened.getVersions(entry.id)).toEqual([]);
    });

    it('retains partial text and checkpoint references when a completed version becomes primary', async () => {
      const resumeId = 'c'.repeat(64);
      const entry = await service.store('Partial text', { partial: true, resumeId, settings: { model: 'base' } });
      const version = service.addVersion(entry.id, 'Reviewed', { partial: false });
      service.selectVersion(entry.id, version.id);
      expect(entry).toMatchObject({ partial: false, resumeId: null });
      expect(service.referencesResumeJob(resumeId, entry.id)).toBe(true);
      expect(service.getVersion(entry.id, 'original')).toMatchObject({ partial: true, resumeId, text: 'Partial text' });
    });

    it('filters primary transcript text within inclusively bounded local calendar days', async () => {
      const before = await service.store('Training handoff before the selected day');
      before.date = new Date(2026, 8, 24, 23, 59, 59, 999).toISOString();
      const onDate = await service.store('Training handoff on the selected day');
      onDate.date = new Date(2026, 8, 25, 23, 59, 59, 999).toISOString();
      const after = await service.store('Training handoff after the selected day');
      after.date = new Date(2026, 8, 26, 0, 0, 0, 0).toISOString();
      expect(service.list({ query: 'training handoff', dateFrom: '2026-09-25', dateTo: '2026-09-25' }))
        .toEqual([onDate]);
    });
  });

  describe('reindex()', () => {
    it('rebuilds index from txt files on disk', async () => {
      const entry = await service.store('Reindex me', {});

      const count = await service.reindex();
      expect(count).toBe(1);
      expect(service.index[0].id).toBe(entry.id);
    });

    it('preserves existing metadata for known ids', async () => {
      const entry = await service.store('Keep my meta', {});
      const originalTitle = entry.title;
      const originalSummary = entry.summary;

      await service.reindex();
      const found = service.index.find(e => e.id === entry.id);
      expect(found.title).toBe(originalTitle);
      expect(found.summary).toBe(originalSummary);
    });

    it('creates stub entry for orphaned txt files (no existing index entry)', async () => {
      const id = 'orphan-id-1234';
      const txtPath = path.join(testDataDir, `${id}.txt`);
      if (!fs.existsSync(testDataDir)) fs.mkdirSync(testDataDir, { recursive: true });
      fs.writeFileSync(txtPath, 'orphan transcription content', 'utf8');

      service.index = [];

      const count = await service.reindex();
      expect(count).toBe(1);
      expect(service.index[0].id).toBe(id);
      expect(service.index[0].title).toContain(id.slice(0, 8));
    });

    it('returns 0 when no txt files present', async () => {
      const count = await service.reindex();
      expect(count).toBe(0);
    });
  });
});
