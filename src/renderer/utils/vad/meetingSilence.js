import { detect } from './energyVAD.js';

export class MeetingSilence {
    constructor(sampleRate) {
        this.sampleRate = sampleRate;
        this.reset();
    }

    reset() {
        this.quiet = 0;
        this.voiced = 0;
        this.gap = 0;
        this.prompted = false;
    }

    push(frame) {
        const { isSpeech } = detect(frame, this.sampleRate, null, { absEnergyFloor: 0.005 });
        this.quiet += frame.length;
        if (isSpeech) {
            this.gap = 0;
            this.voiced += frame.length;
            if (this.voiced >= this.sampleRate * 1.25) {
                this.quiet = 0;
                if (this.prompted) {
                    this.prompted = false;
                    return 'speech';
                }
            }
        } else {
            this.gap += frame.length;
            if (this.gap >= this.sampleRate * 0.5) this.voiced = 0;
        }
        if (!this.prompted && !this.voiced && this.quiet >= this.sampleRate * 60) {
            this.prompted = true;
            return 'quiet';
        }
    }
}
