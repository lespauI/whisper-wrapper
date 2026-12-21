const { MeetingSilence } = require('../../../src/renderer/utils/vad/meetingSilence');

const rate = 16000;
const quiet = new Float32Array(320).fill(0.001);
const voice = Float32Array.from(quiet, (_, i) => 0.1 * Math.sin(2 * Math.PI * 200 * i / rate));
let detector;

beforeEach(() => {
    detector = new MeetingSilence(rate);
});

function feed(ms, frame = quiet) {
    const events = [];
    for (let i = 0; i < ms; i += 20) {
        const state = detector.push(frame);
        if (state) events.push(state);
    }
    return events;
}

it('prompts once at 60 seconds despite brief sounds and low background noise', () => {
    expect(feed(28000)).toEqual([]);
    feed(900, voice);
    feed(1000);
    feed(400, voice);
    expect(feed(29680)).toEqual([]);
    expect(feed(20)).toEqual(['quiet']);
    expect(feed(65000)).toEqual([]);
});

it('defers a prompt during a potential utterance and resets on sustained conversation', () => {
    feed(59500);
    expect(feed(800, voice)).toEqual([]);
    expect(feed(200)).toEqual([]);
    expect(feed(800, voice)).toEqual([]);
    expect(feed(59980)).toEqual([]);
    expect(feed(20)).toEqual(['quiet']);
    expect(feed(900, voice)).toEqual([]);
    expect(feed(600)).toEqual([]);
    expect(feed(1400, voice)).toEqual(['speech']);
    expect(feed(60000)).toEqual(['quiet']);
});

it('rearms after Continue and ignores time before a pause', () => {
    expect(feed(60000)).toEqual(['quiet']);
    detector.reset();
    expect(feed(59000)).toEqual([]);
    detector.reset();
    expect(feed(59980)).toEqual([]);
    expect(feed(20)).toEqual(['quiet']);
});
