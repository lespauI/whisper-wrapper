const path = require('path');
const gigaam = require('../../src/services/gigaamService');
const TranscriptionService = require('../../src/services/transcriptionService');

(gigaam.isInstalled() ? describe : describe.skip)('Offline GigaAM v4 MLX', () => {
    it('transcribes speech and exports timestamps using the local engine', async () => {
        const service = new TranscriptionService();
        service.setModel('gigaam-v4');
        const result = await service.transcribeFile(path.resolve(__dirname, '../data/test.wav'));
        expect(result.model).toBe('gigaam-v4');
        expect(result.text).toMatch(/thank|call|contacting/i);
        expect(result.segments.length).toBeGreaterThan(0);
        expect(result.srt).toContain('-->');
        expect(result.vtt).toContain('-->');
    }, 60000);

    it('handles input with no speech', async () => {
        const file = path.resolve(__dirname, '../fixtures/audio/silence_5s.wav');
        await expect(gigaam.transcribeFile(file)).resolves.toMatchObject({
            success: true, text: '', segments: []
        });
    }, 60000);
});
