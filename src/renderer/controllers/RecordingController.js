/**
 * Recording Controller
 * Manages audio recording, visualization, auto-save, and transcription
 */

import { RECORDING_SETTINGS, TABS, CSS_CLASSES, SELECTORS } from '../utils/Constants.js';
import { EventHandler } from '../utils/EventHandler.js';
import { UIHelpers } from '../utils/UIHelpers.js';
import { calibrate as energyCalibrate, detect as energyDetect } from '../utils/vad/energyVAD.js';
import { calibrate as webrtcCalibrate, detect as webrtcDetect } from '../utils/vad/webrtcVAD.js';
import { MeetingSilence } from '../utils/vad/meetingSilence.js';
import { segment as segmentPCM } from '../utils/vad/segmenter.js';
import { encodePCM16 } from '../utils/wavEncoder.js';
import * as VADMetrics from '../utils/metrics.js';

export class RecordingController {
    constructor(appState, statusController, tabController) {
        this.appState = appState;
        this.statusController = statusController;
        this.tabController = tabController;
        
        // Recording state
        this.mediaRecorder = null;
        this.audioContext = null;
        this.analyser = null;
        this.microphone = null;
        this.dataArray = null;
        this.audioChunks = [];
        this.recordingBlob = null;
        this.isRecording = false;
        this.isPaused = false;
        this.recordingStartTime = null;
        this.recordingTimer = null;
        this.animationId = null;

        // Capture mode state
        this.captureMode = 'microphone';
        this._micStream = null;
        this._systemAudioStream = null;
        this._mixAudioContext = null;

        // VAD gating state (pre-capture gating for ongoing transcription)
        this._vad = {
            engine: 'energy',        // 'energy' | 'webrtc'
            mode: 'balanced',        // strictness preset
            fn: { calibrate: energyCalibrate, detect: energyDetect },
            enabled: true,
            silenceIndicator: true,
            processor: null,          // ScriptProcessorNode
            residual: new Float32Array(0),
            frameSamples: 0,
            frameMs: 0,
            state: null,              // calibration/adaptive state
            calibrating: false,
            calibrationFrames: [],
            calibrationTargetMs: 800,
            sensitivity: 0.6,
            adaptive: true,
            minSpeechMs: 240,
            minSilenceMs: 350,
            leadInMs: 200,
            hangoverMs: 250,
            voicedRunMs: 0,
            silenceRunMs: 0,
        };
        this._speech = {
            active: false,            // true when current speech chunk recorder is running
            startMs: 0,
            voicedMs: 0,
            provisional: false,       // until minSpeechMs reached
            chunkNumber: 0,
            chunkRecorder: null,
            chunkData: [],
        };
        
        // Auto-save state
        this.recordingAutoSave = {
            sessionId: null,
            chunkIndex: 0,
            savedChunks: [],
            tempDirectory: null,
            autoSaveTimer: null
        };

        // Ongoing transcription state
        this.ongoingTranscription = {
            enabled: false,
            chunkDuration: 5, // seconds
            currentChunkRecorder: null,
            transcriptionText: '', // Keep for backwards compatibility
            chunks: [], // Array of individual chunk texts
            status: 'complete',
            partial: false,
            issues: [],
            resumeIds: [],
            chunkCount: 0,
            chunkQueue: [], // Queue of chunks waiting for transcription
            processingQueue: false, // Background transcription worker status
            chunkTimer: null, // Timer for creating chunks
            // Smart chunking settings
            audioLevelThreshold: 15, // Below this % = quiet moment, good to cut
            maxExtensionTime: 2000, // Maximum 2 seconds extension
            chunkStartTime: null, // When current chunk started
            pendingStop: false // Whether we're waiting for a quiet moment to stop
        };

        this.init();
    }

    init() {
        this.setupRecordingControls();
        this.setupMeetingDetection();
        this.setupRecordingSettings();
        this.initializeVisualization();
        this.setupEventListeners();
        this.initializeOngoingTranscriptionControls();
    }

    setupMeetingDetection() {
        const calls = window.electronAPI?.calls;
        const toggle = UIHelpers.getElementById('call-watch');
        if (!calls || !toggle) return;
        const banner = UIHelpers.getElementById('call-banner');
        const status = UIHelpers.getElementById('call-watch-state');
        const reportError = error => {
            status.textContent = error.message;
        };
        this.showReminder = reason => calls.reminder(reason).catch(reportError);
        const dismiss = () => {
            banner.classList.add('hidden');
            this.showReminder(false);
        };
        this.dismissMeeting = dismiss;
        this.setMeetingRecording = recording => {
            if (!recording) {
                this.stopMeetingMonitor();
                if (toggle.checked) status.textContent = 'Checking the active tab every 10 seconds';
            }
            if (toggle.checked) calls.recording(recording).catch(reportError);
        };
        this.unsubscribeCalls = calls.onStatus(({ provider, error, active, notify, monitoring, closed, choice }) => {
            if (!toggle.checked) return;
            if (monitoring && this.isRecording) {
                banner.classList.add('hidden');
                status.textContent = 'Напомним о записи при закрытии вкладки или после минуты без разговора';
                try {
                    this.startMeetingMonitor();
                } catch (monitorError) {
                    this.stopMeetingMonitor();
                    status.textContent = 'Проверка тишины недоступна. ' + monitorError.message;
                }
                return;
            }
            if (closed && this.isRecording) {
                this.meetingTabClosed = true;
                if (!this.isPaused) this.offerStop('closed');
                return;
            }
            if (choice) {
                if (!this.isRecording || this.isPaused || !this.stopReason) return;
                this.stopReason = null;
                this.meetingTabClosed = false;
                this.meetingSilence?.reset();
                if (choice === 'stop') this.stopRecording();
                return;
            }
            if (error || active === false) banner.classList.add('hidden');
            status.textContent = error || 'Checking the active tab every 10 seconds';
            if (!provider || this.isRecording || this._starting || this._finishingRecording) return;
            UIHelpers.getElementById('call-provider').textContent = provider + ' in Yab';
            banner.classList.remove('hidden');
            if (notify) this.showReminder(true);
        });
        const update = async () => {
            banner.classList.add('hidden');
            status.textContent = toggle.checked ? 'Checking Yab…' : 'Active Meet, Zoom and Teams tabs';
            try {
                if (!toggle.checked) this.stopMeetingMonitor();
                await calls.watch(toggle.checked);
                if (toggle.checked && this.isRecording) this.setMeetingRecording(true);
                localStorage.setItem('watchYab', String(toggle.checked));
            } catch (error) {
                toggle.checked = false;
                status.textContent = error.message;
            }
        };
        toggle.checked = localStorage.getItem('watchYab') === 'true';
        if (toggle.checked) update();
        toggle.addEventListener('change', update);
        EventHandler.addListener('#call-dismiss', 'click', dismiss);
        EventHandler.addListener('#call-record', 'click', () => {
            if (this.isRecording || this._starting || this._finishingRecording) return;
            if (!toggle.checked || banner.classList.contains('hidden')) return;
            this.tabController.switchTab(TABS.RECORD);
            const selector = UIHelpers.getElementById('capture-mode-select');
            selector.value = 'both';
            selector.dispatchEvent(new Event('change'));
            this.startRecording();
        });
    }

    offerStop(reason) {
        if (this.stopReason === reason || (this.stopReason === 'closed' && reason === 'quiet')) return;
        this.stopReason = reason;
        this.showReminder(reason);
    }

    startMeetingMonitor() {
        if (this.meetingProcessor) return;
        const detector = new MeetingSilence(this.audioContext.sampleRate);
        this.meetingSilence = detector;
        const processor = this.audioContext.createScriptProcessor(1024, 1, 1);
        processor.onaudioprocess = event => {
            if (!this.isRecording || this.isPaused) return;
            const state = detector.push(event.inputBuffer.getChannelData(0));
            if (state === 'quiet') this.offerStop('quiet');
            if (state === 'speech' && this.stopReason === 'quiet') this.offerStop(false);
        };
        processor.connect(this.audioContext.destination);
        this.microphone.connect(processor);
        this.meetingProcessor = processor;
    }

    stopMeetingMonitor() {
        if (this.meetingProcessor) {
            this.meetingProcessor.onaudioprocess = null;
            this.microphone.disconnect(this.meetingProcessor);
            this.meetingProcessor.disconnect();
        }
        this.meetingProcessor = null;
        this.meetingSilence = null;
        this.meetingTabClosed = false;
        this.stopReason = null;
    }

    setupEventListeners() {
        // Listen to app state changes
        this.appState.subscribe('recording', (data) => {
            this.handleRecordingStateChange(data);
        });
    }

    /**
     * Initialize ongoing transcription controls
     */
    initializeOngoingTranscriptionControls() {
        // Initialize UI controls with default values
        const ongoingCheckbox = UIHelpers.getElementById('ongoing-transcription');
        const chunkDurationSelect = UIHelpers.getElementById('chunk-duration');
        
        if (ongoingCheckbox) {
            ongoingCheckbox.checked = false;
        }
        
        if (chunkDurationSelect) {
            chunkDurationSelect.value = '5';
        }
        
        // Initialize visibility
        this.updateOngoingTranscriptionVisibility();
        
        // Set initial app state for new settings
        const currentState = this.appState.getRecordingState();
        this.appState.setRecordingState({
            ...currentState,
            ongoingTranscription: false,
            chunkDuration: 5
        });
    }

    /**
     * Set up recording control buttons
     */
    setupRecordingControls() {
        // Recording controls
        EventHandler.addListener('#start-record-btn', 'click', () => {
            this.startRecording();
        });

        EventHandler.addListener('#pause-record-btn', 'click', () => {
            this.pauseRecording();
        });

        EventHandler.addListener('#resume-record-btn', 'click', () => {
            this.resumeRecording();
        });

        EventHandler.addListener('#stop-record-btn', 'click', () => {
            this.stopRecording();
        });

        EventHandler.addListener('#save-record-btn', 'click', () => {
            this.saveRecording();
        });

        EventHandler.addListener('#transcribe-record-btn', 'click', () => {
            this.transcribeRecording();
        });

        EventHandler.addListener('#clear-record-btn', 'click', () => {
            this.clearRecording();
        });
    }

    /**
     * Set up recording settings controls
     */
    setupRecordingSettings() {
        EventHandler.addListener('#quality-select', 'change', (e) => {
            const settings = this.appState.getRecordingState();
            this.appState.setRecordingState({
                ...settings,
                quality: e.target.value
            });
        });

        EventHandler.addListener('#format-select', 'change', (e) => {
            const settings = this.appState.getRecordingState();
            this.appState.setRecordingState({
                ...settings,
                format: e.target.value
            });
        });

        EventHandler.addListener('#auto-transcribe', 'change', (e) => {
            const settings = this.appState.getRecordingState();
            this.appState.setRecordingState({
                ...settings,
                autoTranscribe: e.target.checked
            });
            this.updateRecordingUI();
        });

        EventHandler.addListener('#ongoing-transcription', 'change', (e) => {
            const settings = this.appState.getRecordingState();
            this.appState.setRecordingState({
                ...settings,
                ongoingTranscription: e.target.checked
            });
            this.updateOngoingTranscriptionVisibility();
        });

        EventHandler.addListener('#chunk-duration', 'change', (e) => {
            const settings = this.appState.getRecordingState();
            this.appState.setRecordingState({
                ...settings,
                chunkDuration: parseInt(e.target.value)
            });
        });

        // ---- Capture mode selection ----
        EventHandler.addListener('#capture-mode-select', 'change', EventHandler.createAsyncHandler(async (e) => {
            const mode = e.target.value;
            if (mode === 'microphone' || mode === 'system' || mode === 'both') {
                this.captureMode = mode;
                const result = await window.electronAPI.setConfig({ recording: { captureMode: mode } });
                if (result?.success === false) this.statusController.showWarning(result.error);
                await this._updateCaptureModeUI(mode);
            }
        }));

        // ---- VAD Settings: enable/disable, mode, engine ----
        EventHandler.addListener('#vad-enabled', 'change', EventHandler.createAsyncHandler(async (e) => {
            const enabled = !!e.target.checked;
            try { await window.electronAPI.setConfig({ vad: { enabled } }); } catch {}
            this._applyVADRuntime({ enabled });
        }));

        EventHandler.addListener('#vad-mode', 'change', EventHandler.createAsyncHandler(async (e) => {
            const mode = String(e.target.value || 'balanced');
            try { await window.electronAPI.setConfig({ vad: { mode } }); } catch {}
            this._applyVADRuntime({ mode });
        }));

        EventHandler.addListener('#vad-engine', 'change', EventHandler.createAsyncHandler(async (e) => {
            const engine = String(e.target.value || 'energy');
            try { await window.electronAPI.setConfig({ vad: { engine } }); } catch {}
            this._applyVADRuntime({ engine });
        }));

        // ---- Language Settings (mirror of settings panel) ----
        // Per-field request sequence to ignore results from stale in-flight saves.
        this._languageSaveSeq = 0;
        this._translateSaveSeq = 0;

        EventHandler.addListener('#record-language-select', 'change', EventHandler.createAsyncHandler(async (e) => {
            const seq = ++this._languageSaveSeq;
            const uiValue = String(e.target.value || '');
            const language = uiValue === '' ? 'auto' : uiValue;
            let saved = false;
            let errMsg = null;
            try {
                const result = await window.electronAPI.setConfig({ language });
                saved = !result || result.success !== false;
                if (!saved) errMsg = (result && result.message) || 'Failed to save language';
            } catch (err) {
                errMsg = err?.message || 'Failed to save language';
                console.warn('Failed to persist language:', errMsg);
            }
            // Ignore stale results — only the latest request may touch the UI.
            if (seq !== this._languageSaveSeq) return;
            if (saved) {
                // Reassert the resolved value on both controls so an earlier
                // failed rollback cannot leave the Recording control stale.
                if (e.target) e.target.value = uiValue;
                const settingsEl = UIHelpers.getElementById('language-select');
                if (settingsEl) settingsEl.value = uiValue;
            } else {
                await this._restoreLanguageUiFromConfig(e.target);
                if (seq !== this._languageSaveSeq) return;
                if (this.statusController && this.statusController.showError) {
                    this.statusController.showError(errMsg);
                }
            }
        }));

        EventHandler.addListener('#record-translate-checkbox', 'change', EventHandler.createAsyncHandler(async (e) => {
            const seq = ++this._translateSaveSeq;
            const translate = !!e.target.checked;
            let saved = false;
            let errMsg = null;
            try {
                const result = await window.electronAPI.setConfig({ translate });
                saved = !result || result.success !== false;
                if (!saved) errMsg = (result && result.message) || 'Failed to save translate option';
            } catch (err) {
                errMsg = err?.message || 'Failed to save translate option';
                console.warn('Failed to persist translate:', errMsg);
            }
            if (seq !== this._translateSaveSeq) return;
            if (saved) {
                if (e.target) e.target.checked = translate;
                const settingsEl = UIHelpers.getElementById('translate-checkbox');
                if (settingsEl) settingsEl.checked = translate;
            } else {
                await this._restoreTranslateUiFromConfig(e.target);
                if (seq !== this._translateSaveSeq) return;
                if (this.statusController && this.statusController.showError) {
                    this.statusController.showError(errMsg);
                }
            }
        }));

        // Initialize VAD settings UI from persisted config
        this._loadVADSettingsIntoUI();
    }

    /**
     * Load persisted VAD settings into recording UI controls
     */
    async _loadVADSettingsIntoUI() {
        try {
            const cfg = await window.electronAPI.getConfig();
            const v = (cfg && cfg.vad) || {};
            const enabled = !!v.enabled;
            const mode = (v.mode === 'conservative' || v.mode === 'balanced' || v.mode === 'aggressive') ? v.mode : 'balanced';
            const engine = (v.engine === 'webrtc' || v.engine === 'energy') ? v.engine : 'energy';
            const elEnabled = UIHelpers.getElementById('vad-enabled');
            const elMode = UIHelpers.getElementById('vad-mode');
            const elEngine = UIHelpers.getElementById('vad-engine');
            if (elEnabled) elEnabled.checked = enabled;
            if (elMode) elMode.value = mode;
            if (elEngine) elEngine.value = engine;

            const r = (cfg && cfg.recording) || {};
            const captureMode = (r.captureMode === 'system' || r.captureMode === 'both') ? r.captureMode : 'microphone';
            this.captureMode = captureMode;
            const elCaptureMode = UIHelpers.getElementById('capture-mode-select');
            if (elCaptureMode) elCaptureMode.value = captureMode;
            await this._updateCaptureModeUI(captureMode);

            const persistedLang = cfg && cfg.language;
            const langUi = (!persistedLang || persistedLang === 'auto') ? '' : persistedLang;
            const persistedTranslate = !!(cfg && cfg.translate);
            const elLang = UIHelpers.getElementById('record-language-select');
            if (elLang) elLang.value = langUi;
            const elTranslate = UIHelpers.getElementById('record-translate-checkbox');
            if (elTranslate) elTranslate.checked = persistedTranslate;
        } catch (e) {
            console.warn('Failed to load VAD settings into UI:', e?.message);
        }
    }

    /**
     * Read the currently persisted language and write it back into the given
     * Recording-screen select (and mirror into the Settings panel control).
     * Used to roll back a failed save without relying on a local cache.
     */
    async _restoreLanguageUiFromConfig(targetEl) {
        try {
            const cfg = await window.electronAPI.getConfig();
            const persisted = cfg && cfg.language;
            const langUi = (!persisted || persisted === 'auto') ? '' : persisted;
            if (targetEl) targetEl.value = langUi;
            const settingsEl = UIHelpers.getElementById('language-select');
            if (settingsEl) settingsEl.value = langUi;
        } catch (err) {
            console.warn('Failed to reload language from config:', err?.message);
        }
    }

    /**
     * Read the currently persisted translate flag and write it back into the
     * given Recording-screen checkbox (and mirror into the Settings panel).
     */
    async _restoreTranslateUiFromConfig(targetEl) {
        try {
            const cfg = await window.electronAPI.getConfig();
            const persisted = !!(cfg && cfg.translate);
            if (targetEl) targetEl.checked = persisted;
            const settingsEl = UIHelpers.getElementById('translate-checkbox');
            if (settingsEl) settingsEl.checked = persisted;
        } catch (err) {
            console.warn('Failed to reload translate from config:', err?.message);
        }
    }

    /**
     * Apply VAD partial settings at runtime and reconfigure gating if needed
     * @param {{enabled?: boolean, mode?: string, engine?: string}} partial
     */
    _applyVADRuntime(partial = {}) {
        // Merge simple fields
        if (typeof partial.enabled === 'boolean') this._vad.enabled = partial.enabled;
        if (typeof partial.engine === 'string') this._vad.engine = (partial.engine === 'webrtc' ? 'webrtc' : 'energy');
        if (typeof partial.mode === 'string') {
            const m = partial.mode;
            this._vad.mode = (m === 'conservative' || m === 'aggressive' || m === 'balanced') ? m : 'balanced';
        }

        // Update engine function mapping
        if (this._vad.engine === 'webrtc') {
            this._vad.fn = { calibrate: webrtcCalibrate, detect: webrtcDetect };
        } else {
            this._vad.fn = { calibrate: energyCalibrate, detect: energyDetect };
        }

        // Recompute preset-driven tunables to reflect mode/engine
        const PRESETS = {
            energy: {
                conservative: { sensitivity: 0.70, minSpeechMs: 200, minSilenceMs: 300, hangoverMs: 200 },
                balanced:     { sensitivity: 0.60, minSpeechMs: 240, minSilenceMs: 350, hangoverMs: 250 },
                aggressive:   { sensitivity: 0.45, minSpeechMs: 300, minSilenceMs: 450, hangoverMs: 350 },
            },
            webrtc: {
                conservative: { sensitivity: 0.70, minSpeechMs: 200, minSilenceMs: 300, hangoverMs: 200 },
                balanced:     { sensitivity: 0.55, minSpeechMs: 240, minSilenceMs: 350, hangoverMs: 250 },
                aggressive:   { sensitivity: 0.40, minSpeechMs: 320, minSilenceMs: 450, hangoverMs: 350 },
            }
        };
        const preset = (PRESETS[this._vad.engine] || PRESETS.energy)[this._vad.mode] || PRESETS.energy.balanced;
        this._vad.sensitivity = preset.sensitivity;
        this._vad.minSpeechMs = Math.max(80, preset.minSpeechMs);
        this._vad.minSilenceMs = Math.max(120, preset.minSilenceMs);
        this._vad.hangoverMs = Math.max(0, preset.hangoverMs);

        // Live reconfiguration when recording + ongoing transcription is enabled
        if (this.isRecording && this.ongoingTranscription?.enabled && !this.isPaused) {
            // Tear down any existing gating graph
            this._teardownVADProcessor();

            if (this._vad.enabled) {
                // Switch to listening state and re-setup processor
                if (this._vad.silenceIndicator) UIHelpers.setText('#ongoing-transcription-status', 'Listening...');
                this._setupVADProcessor();
            } else {
                // Ensure we keep recording via time-based chunking
                UIHelpers.setText('#ongoing-transcription-status', 'Recording...');
                // Kick a new chunk if none is running
                setTimeout(() => {
                    if (this.ongoingTranscription.enabled && this.isRecording && !this.isPaused) {
                        this.startChunkRecording();
                    }
                }, 200);
            }
        }
    }

    async _getSystemAudioStream() {
        const stream = navigator.mediaDevices.getDisplayMedia
            ? await navigator.mediaDevices.getDisplayMedia({
                video: true, audio: { suppressLocalAudioPlayback: false }, systemAudio: 'include'
            })
            : await this._getDesktopStream();
        for (const track of stream.getVideoTracks()) {
            track.stop();
            stream.removeTrack(track);
        }
        const audio = stream.getAudioTracks();
        if (!audio.some(track => track.readyState === 'live')) {
            stream.getTracks().forEach(track => track.stop());
            throw new Error(audio.length ? 'No live system audio. Check screen and system audio permissions, then restart the app.'
                : 'System audio capture returned no audio tracks. Check system audio permissions and output device.');
        }
        return stream;
    }

    async _getDesktopStream() {
        const result = await window.electronAPI.getAudioSources();

        if (!result.success || !result.systemAudioSupported) {
            throw new Error('System audio capture is not supported on this platform.');
        }

        const screenSource = result.sources.find((s) => s.id.startsWith('screen:'));
        if (!screenSource) {
            throw new Error('No screen source found for system audio capture. On macOS, a virtual audio driver such as BlackHole may be required.');
        }

        const mandatory = { chromeMediaSource: 'desktop', chromeMediaSourceId: screenSource.id };
        return navigator.mediaDevices.getUserMedia({ audio: { mandatory }, video: { mandatory } });
    }

    _watchInput(stream, name) {
        for (const track of stream?.getAudioTracks() || []) {
            if (track.readyState === 'ended') throw new Error(name + ' disconnected.');
            track.onended = () => {
                if (!this.isRecording) return;
                this.stopRecording();
                this.statusController.showError(name + ' disconnected. Recording stopped.');
            };
        }
    }

    async _getMixedStream(micStream, systemStream) {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        this._mixAudioContext = ctx;
        if (ctx.state === 'suspended') await ctx.resume();
        const destination = ctx.createMediaStreamDestination();

        const micSource = ctx.createMediaStreamSource(micStream);
        const sysSource = ctx.createMediaStreamSource(systemStream);
        this.systemAnalyser = ctx.createAnalyser();
        this.systemAnalyser.fftSize = 256;
        this.systemSamples = new Uint8Array(this.systemAnalyser.frequencyBinCount);
        sysSource.connect(this.systemAnalyser);

        const micGain = ctx.createGain();
        const sysGain = ctx.createGain();
        micGain.gain.value = 0.7;
        sysGain.gain.value = 0.7;

        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -6;
        compressor.knee.value = 30;
        compressor.ratio.value = 8;
        compressor.attack.value = 0.003;
        compressor.release.value = 0.25;

        micSource.connect(micGain);
        sysSource.connect(sysGain);
        micGain.connect(compressor);
        sysGain.connect(compressor);
        compressor.connect(destination);

        return destination.stream;
    }

    async _updateCaptureModeUI(mode) {
        const warningEl = UIHelpers.getElementById('system-audio-warning');
        const warningTextEl = UIHelpers.getElementById('system-audio-warning-text');
        if (!warningEl || !warningTextEl) return;

        if (mode === 'microphone') {
            UIHelpers.addClass('#system-audio-warning', 'hidden');
            return;
        }

        if (navigator.mediaDevices.getDisplayMedia) {
            warningTextEl.textContent = 'Includes all system sounds, even in headphones. Allow screen and system audio access when prompted. Video is discarded.';
            UIHelpers.removeClass('#system-audio-warning', 'hidden');
            return;
        }

        try {
            const result = await window.electronAPI.getAudioSources();
            if (!result.success || !result.systemAudioSupported) {
                warningTextEl.textContent = 'System audio capture is not supported on this platform.';
                UIHelpers.removeClass('#system-audio-warning', 'hidden');
                return;
            }

            if (result.platform === 'darwin') {
                warningTextEl.textContent = 'System audio on macOS requires a virtual audio driver (e.g. BlackHole). Install BlackHole (free) from https://existential.audio/blackhole and select it as your output device.';
                UIHelpers.removeClass('#system-audio-warning', 'hidden');
            } else {
                UIHelpers.addClass('#system-audio-warning', 'hidden');
            }
        } catch (e) {
            console.warn('Failed to check audio source availability:', e?.message);
            UIHelpers.addClass('#system-audio-warning', 'hidden');
        }
    }

    /**
     * Start audio recording
     */
    async startRecording() {
        if (this.isRecording || this._starting || this._finishingRecording) return;
        this._starting = true;
        try {
            this.dismissMeeting?.();
            const captureMode = this.captureMode || 'microphone';

            let stream;
            if (captureMode === 'microphone') {
                const constraints = this.getRecordingConstraints();
                stream = await navigator.mediaDevices.getUserMedia(constraints);
                this._micStream = stream;
                this._systemAudioStream = null;
            } else if (captureMode === 'system') {
                stream = await this._getSystemAudioStream();
                this._systemAudioStream = stream;
                this._micStream = null;
            } else {
                const micConstraints = this.getRecordingConstraints();
                const [system, mic] = await Promise.allSettled([
                    this._getSystemAudioStream(),
                    navigator.mediaDevices.getUserMedia(micConstraints)
                ]);
                this._systemAudioStream = system.value;
                this._micStream = mic.value;
                if (system.status === 'rejected') throw system.reason;
                if (mic.status === 'rejected') throw mic.reason;
                stream = await this._getMixedStream(mic.value, system.value);
            }

            this._watchInput(this._micStream, 'Microphone');
            this._watchInput(this._systemAudioStream, 'System audio');

            // Set up audio context for visualization and level monitoring
            this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
            this.analyser = this.audioContext.createAnalyser();
            this.microphone = this.audioContext.createMediaStreamSource(stream);
            
            this.analyser.fftSize = 256;
            this.analyser.smoothingTimeConstant = 0.8;
            this.microphone.connect(this.analyser);
            
            const bufferLength = this.analyser.frequencyBinCount;
            this.dataArray = new Uint8Array(bufferLength);
            
            // Set up MediaRecorder
            const mimeType = this.getMimeType();
            this.mediaRecorder = new MediaRecorder(stream, { mimeType });
            this.audioChunks = [];
            this.recordingBlob = null;
            
            this.mediaRecorder.ondataavailable = (event) => {
                if (event.data.size > 0) {
                    this.audioChunks.push(event.data);
                }
            };
            
            this.mediaRecorder.onstop = () => this.finishRecording(mimeType);
            
            this.mediaRecorder.start(100); // Collect data every 100ms
            this.isRecording = true;
            this.isPaused = false;
            this.recordingStartTime = Date.now();
            this.setMeetingRecording?.(true);
            
            // Initialize auto-save session
            await this.initializeAutoSaveSession();
            if (!this.isRecording) return;
            
            // Update state and UI
            this.appState.setRecordingState({
                isRecording: true,
                isPaused: false,
                startTime: this.recordingStartTime,
                blob: null
            });

            this.updateRecordingUI();
            this.startRecordingTimer();
            this.startVisualization();
            this.startAutoSaveTimer();
            
            // Initialize ongoing transcription if enabled
            await this.initializeOngoingTranscription();
            if (!this.isRecording) return;
            
            this.statusController.updateStatus('Recording... (Auto-save enabled)');
            
        } catch (error) {
            if (this.isRecording) await this.stopRecording();
            else {
                this._releaseCapture();
                if (this.audioContext) this.audioContext.close();
                this.audioContext = null;
            }
            console.error('Error starting recording:', error);
            const msg = (this.captureMode !== 'microphone')
                ? `Failed to start recording: ${error.message}`
                : 'Failed to start recording. Please check microphone permissions.';
            this.statusController.showError(msg);
        } finally {
            this._starting = false;
        }
    }

    _releaseCapture(recorderStream) {
        for (const stream of new Set([recorderStream, this._micStream, this._systemAudioStream])) {
            for (const track of stream?.getTracks() || []) {
                track.onended = null;
                track.stop();
            }
        }
        this._micStream = null;
        this._systemAudioStream = null;
        if (this._mixAudioContext) this._mixAudioContext.close();
        this._mixAudioContext = null;
        this.systemAnalyser = null;
        UIHelpers.setText('#system-level', '');
    }

    /**
     * Pause recording
     */
    pauseRecording() {
        if (this.mediaRecorder && this.isRecording && !this.isPaused) {
            this.mediaRecorder.pause();
            this.isPaused = true;
            this.meetingSilence?.reset();
            if (this.stopReason) this.offerStop(false);
            
            // Update state
            this.appState.setRecordingState({ isPaused: true });
            
            this.updateRecordingUI();
            this.stopRecordingTimer();
            this.stopVisualization();
            
            // Pause ongoing transcription
            this.pauseOngoingTranscription();
            
            this.statusController.updateStatus('Recording paused');
        }
    }

    /**
     * Resume recording
     */
    resumeRecording() {
        if (this.mediaRecorder && this.isPaused) {
            this.mediaRecorder.resume();
            this.isPaused = false;
            if (this.meetingTabClosed) this.offerStop('closed');
            
            // Update state
            this.appState.setRecordingState({ isPaused: false });
            
            this.updateRecordingUI();
            this.startRecordingTimer();
            this.startVisualization();
            
            // Resume ongoing transcription
            this.resumeOngoingTranscription();
            
            this.statusController.updateStatus('Recording...');
        }
    }

    /**
     * Stop recording
     */
    async stopRecording() {
        if (this.isRecording && this.mediaRecorder && !this._finishingRecording) {
            this._finishingRecording = true;
            this.setMeetingRecording?.(false);
            this.recordingBlob = null;
            this.appState.setRecordingState({ blob: null });
            this.stopAutoSaveTimer();
            
            const recorderStream = this.mediaRecorder.stream;
            if (this.mediaRecorder.state !== 'inactive') this.mediaRecorder.stop();
            this._releaseCapture(recorderStream);

            // Clean up audio context
            if (this.audioContext) {
                this.audioContext.close();
                this.audioContext = null;
            }
            
            this.isRecording = false;
            this.isPaused = false;
            this.updateRecordingUI();
            this.stopRecordingTimer();
            this.stopVisualization();
            
            // Stop ongoing transcription
            this.stopOngoingTranscription();
            
            // Update state
            this.appState.setRecordingState({
                isRecording: false,
                isPaused: false
            });
            
            this.statusController.updateStatus('Processing recording...');
        }
    }

    /**
     * Save recording to file
     */
    async saveRecording() {
        if (!this.recordingBlob) {
            this.statusController.showError('No recording to save');
            return;
        }

        const recordingBlob = this.recordingBlob;
        const autoSaveSnapshot = {
            sessionId: this.recordingAutoSave.sessionId,
            savedChunks: this.recordingAutoSave.savedChunks.slice()
        };
        
        try {
            // Convert blob to array buffer
            const arrayBuffer = await recordingBlob.arrayBuffer();
            
            // Create filename with timestamp
            const timestamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
            const extension = this.getRecordingExtension(recordingBlob.type);
            const filename = `recording-${timestamp}.${extension}`;
            
            // Save file using Electron API
            const result = await window.electronAPI.saveFile(arrayBuffer, filename);
            
            if (result?.canceled) {
                return;
            }

            if (result?.canceled !== false || typeof result.filePath !== 'string' || result.filePath.trim().length === 0) {
                throw new Error('Recording was not saved to a file');
            }

            await this.cleanupAutoSaveFiles(autoSaveSnapshot);
            this.statusController.updateStatus('Recording saved successfully');
        } catch (error) {
            console.error('Error saving recording:', error);
            this.statusController.showError('Failed to save recording');
        }
    }

    /**
     * Transcribe the recorded audio
     */
    async transcribeRecording() {
        if (!this.recordingBlob) {
            this.statusController.showError('No recording to transcribe');
            return;
        }
        
        if (this.recordingTranscription && !this.recordingTranscription.canceled) return;
        const operation = this.statusController.beginTranscription();
        if (!operation) return;
        this.recordingTranscription = operation;
        let unsubscribe;
        try {
            this.statusController.updateStatus('Processing recording...');
            
            // Convert blob to array buffer
            const arrayBuffer = await this.recordingBlob.arrayBuffer();
            if (operation.canceled) return;
            
            // Set up progress listener
            unsubscribe = window.electronAPI.onTranscriptionProgress((event, progress) => {
                if (!operation.canceled) this.statusController.updateTranscriptionProgress(progress);
            });

            // Start transcription
            const result = await window.electronAPI.transcribeAudio(arrayBuffer);
            console.log('🎬 Manual transcription result from IPC:', result);
            if (typeof this.statusController.isCurrentTranscription === 'function' &&
                !this.statusController.isCurrentTranscription(operation)) return;
            if (result.canceled) {
                this.statusController.updateStatus('Transcription stopped');
                return;
            }
            
            if (result.success) {
                const partial = result.partial === true || result.status === 'partial';
                // Update transcription state
                this.appState.setTranscriptionState({
                    originalText: result.text,
                    currentText: result.text,
                    segments: result.segments || [],
                    isDirty: false,
                    lastSaved: new Date(),
                    history: [result.text],
                    historyIndex: 0,
                    status: result.status || (partial ? 'partial' : 'complete'),
                    partial,
                    issues: Array.isArray(result.issues) ? result.issues : [],
                    resumeId: result.resumeId || null,
                    audioDurationSeconds: result.audioDurationSeconds ?? null,
                    processingDurationMs: result.processingDurationMs ?? null
                });

                // Show transcription result using FileUploadController's working method
                if (window.whisperApp && window.whisperApp.controllers.fileUpload) {
                    await window.whisperApp.controllers.fileUpload.showTranscriptionResult(result.text, result.segments);
                }
                
                if (partial) {
                    this.statusController.showWarning('Recording transcription is partial. Review the flagged audio intervals before use.');
                } else {
                    this.statusController.updateStatus(`Recording transcribed (Language: ${result.language || 'unknown'})`);
                }
                await this.tabController.switchTab(TABS.TRANSCRIPTION);
            } else {
                throw new Error('Transcription failed');
            }
            
        } catch (error) {
            if (typeof this.statusController.isCurrentTranscription === 'function' &&
                !this.statusController.isCurrentTranscription(operation)) return;
            if (operation.canceled) return;
            console.error('Error transcribing recording:', error);
            this.statusController.showError('Failed to transcribe recording');
        } finally {
            unsubscribe?.();
            this.statusController.endTranscription(operation);
            if (this.recordingTranscription === operation) this.recordingTranscription = null;
        }
    }

    /**
     * Clear the current recording
     */
    clearRecording() {
        if (!this.recordingBlob) {
            return;
        }
        
        // Ask for confirmation
        if (confirm('Are you sure you want to clear the recording? This action cannot be undone.')) {
            // Clear recording state
            this.recordingBlob = null;
            this.appState.setRecordingState({ blob: null });
            
            this.updateRecordingUI();
            UIHelpers.hide('#recording-info');
            UIHelpers.setText('#record-time', '00:00');
            UIHelpers.setText('#record-size', '0 KB');
            this.statusController.updateStatus('Recording cleared');
            
            // Clear ongoing transcription
            this.clearOngoingTranscription();
        }
    }

    /**
     * Update ongoing transcription visibility
     */
    updateOngoingTranscriptionVisibility() {
        const container = UIHelpers.getElementById('ongoing-transcription-container');
        const checkbox = UIHelpers.getElementById('ongoing-transcription');
        
        if (checkbox && checkbox.checked) {
            UIHelpers.show(container);
            this.ongoingTranscription.enabled = true;
        } else {
            UIHelpers.hide(container);
            this.ongoingTranscription.enabled = false;
            this.clearOngoingTranscription();
        }
    }

    /**
     * Clear ongoing transcription content
     */
    clearOngoingTranscription() {
        console.log('Clearing ongoing transcription');
        
        const container = UIHelpers.getElementById('ongoing-transcription-text');
        if (container) {
            container.innerHTML = '';
        }
        UIHelpers.setText('#ongoing-transcription-status', 'Ready');
        
        // Reset state
        this.ongoingTranscription.transcriptionText = '';
        this.ongoingTranscription.chunks = [];
        this.ongoingTranscription.status = 'complete';
        this.ongoingTranscription.partial = false;
        this.ongoingTranscription.issues = [];
        this.ongoingTranscription.resumeIds = [];
        this.ongoingTranscription.chunkCount = 0;
        this.ongoingTranscription.chunkQueue = [];
        this.ongoingTranscription.pendingStop = false;
        this.ongoingTranscription.chunkStartTime = null;
        
        // Stop background worker
        this.stopTranscriptionWorker();
        
        // Stop current chunk recorder if active
        if (this.ongoingTranscription.currentChunkRecorder) {
            if (this.ongoingTranscription.currentChunkRecorder.state === 'recording') {
                this.ongoingTranscription.currentChunkRecorder.stop();
            }
            this.ongoingTranscription.currentChunkRecorder = null;
        }
    }

    /**
     * Update ongoing transcription display with latest chunk bold
     */
    updateOngoingTranscriptionDisplay() {
        const container = UIHelpers.getElementById('ongoing-transcription-text');
        if (!container) return;

        if (this.ongoingTranscription.chunks.length === 0) {
            container.innerHTML = '';
            return;
        }

        // Build HTML with all chunks except the last one in normal text
        let html = '';
        const chunks = this.ongoingTranscription.chunks;
        
        for (let i = 0; i < chunks.length; i++) {
            const chunk = chunks[i];
            
            // Add space before chunk (except for the first one)
            if (i > 0) {
                html += ' ';
            }
            
            if (i === chunks.length - 1) {
                // Latest chunk - make it bold
                html += `<span class="latest-chunk">${this.escapeHtml(chunk)}</span>`;
            } else {
                // Previous chunks - normal text
                html += this.escapeHtml(chunk);
            }
        }

        container.innerHTML = html;
        
        // Scroll to bottom
        container.scrollTop = container.scrollHeight;
    }

    /**
     * Escape HTML characters to prevent XSS
     */
    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    /**
     * Generate context prompt from previous transcription for better chunk continuity
     * @returns {string|null} - Last 1000 characters of transcribed text, or null if no text
     */
    generateContextPrompt() {
        if (!this.ongoingTranscription.transcriptionText || this.ongoingTranscription.transcriptionText.length === 0) {
            console.log('📝 No previous transcription text - no context prompt');
            return null;
        }
        
        // Get last 1000 characters as context for better transcription continuity
        const contextPrompt = this.ongoingTranscription.transcriptionText.slice(-1000);
        
        if (contextPrompt.length > 0) {
            console.log(`📝 Generated context prompt (${contextPrompt.length} chars): "${contextPrompt.substring(0, 100)}${contextPrompt.length > 100 ? '...' : ''}"`);
            return contextPrompt;
        }
        
        return null;
    }

    /**
     * Initialize ongoing transcription
     */
    async initializeOngoingTranscription() {
        if (!this.ongoingTranscription.enabled) {
            return;
        }

        // Get chunk duration from UI
        const chunkDurationSelect = UIHelpers.getElementById('chunk-duration');
        this.ongoingTranscription.chunkDuration = chunkDurationSelect ? 
            parseInt(chunkDurationSelect.value) : 5;

        // Clear previous transcription
        this.clearOngoingTranscription();
        
        // Fetch config to determine VAD settings and silence indicator
        let appConfig = null;
        try {
            appConfig = await window.electronAPI.getConfig();
        } catch (e) {
            console.warn('Could not load config for VAD; using defaults', e);
        }
        if (!this.isRecording) return;
        const vadCfg = appConfig?.vad || {};
        const silenceIndicator = appConfig?.recording?.silenceIndicator !== false; // default true

        // Prepare VAD gating settings
        this._vad.enabled = !!vadCfg.enabled;
        this._vad.silenceIndicator = silenceIndicator;
        this._vad.engine = (vadCfg.engine === 'webrtc' || vadCfg.engine === 'energy') ? vadCfg.engine : 'energy';
        this._vad.mode = (vadCfg.mode === 'conservative' || vadCfg.mode === 'aggressive' || vadCfg.mode === 'balanced') ? vadCfg.mode : 'balanced';

        // Select engine functions
        if (this._vad.engine === 'webrtc') {
            this._vad.fn = { calibrate: webrtcCalibrate, detect: webrtcDetect };
        } else {
            this._vad.fn = { calibrate: energyCalibrate, detect: energyDetect };
        }

        // Start per-session VAD metrics (use auto-save sessionId if available)
        try {
            const sessId = this.recordingAutoSave?.sessionId || `recording_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
            VADMetrics.startSession(sessId);
        } catch {}

        // Apply strictness mode presets (WebRTC-like), mapping to tunables
        const PRESETS = {
            energy: {
                conservative: { sensitivity: 0.70, minSpeechMs: 200, minSilenceMs: 300, hangoverMs: 200 },
                balanced:     { sensitivity: 0.60, minSpeechMs: 240, minSilenceMs: 350, hangoverMs: 250 },
                aggressive:   { sensitivity: 0.45, minSpeechMs: 300, minSilenceMs: 450, hangoverMs: 350 },
            },
            webrtc: {
                conservative: { sensitivity: 0.70, minSpeechMs: 200, minSilenceMs: 300, hangoverMs: 200 },
                balanced:     { sensitivity: 0.55, minSpeechMs: 240, minSilenceMs: 350, hangoverMs: 250 },
                aggressive:   { sensitivity: 0.40, minSpeechMs: 320, minSilenceMs: 450, hangoverMs: 350 },
            }
        };
        const preset = (PRESETS[this._vad.engine] || PRESETS.energy)[this._vad.mode] || PRESETS.energy.balanced;

        // Base tunables (calibration/adaptive/lead-in)
        this._vad.adaptive = vadCfg.adaptive !== false;
        this._vad.calibrationTargetMs = Math.max(200, vadCfg.calibrationMs || 800);
        this._vad.leadInMs = Math.max(0, vadCfg.leadInMs || 200);

        // Strictness-controlled tunables (override with mode)
        this._vad.sensitivity = preset.sensitivity;
        this._vad.minSpeechMs = Math.max(80, preset.minSpeechMs);
        this._vad.minSilenceMs = Math.max(120, preset.minSilenceMs);
        this._vad.hangoverMs = Math.max(0, preset.hangoverMs);
        
        // Update status
        if (this._vad.enabled && this._vad.silenceIndicator) {
            UIHelpers.setText('#ongoing-transcription-status', 'Listening...');
        } else {
            UIHelpers.setText('#ongoing-transcription-status', 'Recording...');
        }
        
        // Start the background transcription processor
        this.startTranscriptionWorker();
        
        // Start VAD-driven gating if enabled, else fallback to time-based chunking
        if (this._vad.enabled) {
            this._setupVADProcessor();
        } else {
            // Start first chunk after initial delay to ensure recording is stable
            setTimeout(() => {
                if (this.ongoingTranscription.enabled && this.isRecording) {
                    this.startChunkRecording();
                }
            }, 2000);
        }
    }

    /**
     * Start chunk recording with simple sequential approach
     */
    startChunkRecording() {
        if (!this.ongoingTranscription.enabled || !this.isRecording || this.isPaused) {
            console.log('Chunk recording stopped - conditions not met');
            return;
        }

        try {
            this.ongoingTranscription.chunkCount++;
            const chunkNumber = this.ongoingTranscription.chunkCount;
            console.log(`✓ Starting chunk ${chunkNumber} (${this.ongoingTranscription.chunkDuration}s duration)`);
            
            // Create a new MediaRecorder for this chunk
            const stream = this.mediaRecorder.stream;
            const chunkRecorder = new MediaRecorder(stream, { mimeType: this.getMimeType() });
            const chunkData = [];
            
            this.ongoingTranscription.currentChunkRecorder = chunkRecorder;
            
            chunkRecorder.ondataavailable = (event) => {
                if (event.data.size > 0) {
                    chunkData.push(event.data);
                }
            };
            
            chunkRecorder.onstop = () => {
                console.log(`Chunk ${chunkNumber} completed, adding to transcription queue`);
                
                // Clear the current recorder reference
                if (this.ongoingTranscription.currentChunkRecorder === chunkRecorder) {
                    this.ongoingTranscription.currentChunkRecorder = null;
                }
                
                // Add completed chunk to processing queue
                if (chunkData.length > 0) {
                    this.addChunkToQueue(chunkData, chunkNumber);
                }
                
                // Start next chunk immediately
                setTimeout(() => {
                    if (this.ongoingTranscription.enabled && this.isRecording && !this.isPaused) {
                        this.startChunkRecording();
                    }
                }, 100); // Small delay to avoid overlapping
            };
            
            // Start recording this chunk
            chunkRecorder.start();
            this.ongoingTranscription.chunkStartTime = Date.now();
            
            // Set up smart stopping after the base duration
            setTimeout(() => {
                if (chunkRecorder.state === 'recording' && this.ongoingTranscription.currentChunkRecorder === chunkRecorder) {
                    const currentLevel = this.getCurrentAudioLevel();
                    console.log(`Base duration reached for chunk ${chunkNumber}. Audio level: ${currentLevel}%`);
                    
                    if (currentLevel < this.ongoingTranscription.audioLevelThreshold) {
                        // It's already quiet, stop immediately
                        console.log(`Immediate stop - quiet moment detected (${currentLevel}% < ${this.ongoingTranscription.audioLevelThreshold}%)`);
                        chunkRecorder.stop();
                    } else {
                        // It's loud, wait for a quiet moment (up to maxExtensionTime)
                        console.log(`Waiting for quiet moment - audio level ${currentLevel}% too high`);
                        this.ongoingTranscription.pendingStop = true;
                    }
                }
            }, this.ongoingTranscription.chunkDuration * 1000);
            
        } catch (error) {
            console.error('Error starting chunk recording:', error);
            UIHelpers.setText('#ongoing-transcription-status', 'Error - will retry');
            
            // Retry after a delay
            setTimeout(() => {
                if (this.ongoingTranscription.enabled && this.isRecording) {
                    this.startChunkRecording();
                }
            }, 2000);
        }
    }

    // ======================== VAD PRE-CAPTURE GATING ========================
    _setupVADProcessor() {
        try {
            if (!this.audioContext || !this.microphone) {
                console.warn('VAD: AudioContext or microphone not ready');
                return;
            }
            // ScriptProcessorNode fallback (10–30ms frames). Use 1024 buffer for ~23ms @44.1k.
            const bufferSize = 1024;
            const processor = this.audioContext.createScriptProcessor(bufferSize, 1, 1);
            this._vad.processor = processor;

            const sampleRate = this.audioContext.sampleRate || 44100;
            const targetFrameMs = 20; // default 20 ms frames
            const frameSamples = Math.max(160, Math.round(sampleRate * (targetFrameMs / 1000)));
            this._vad.frameSamples = frameSamples;
            this._vad.frameMs = (frameSamples / sampleRate) * 1000;
            this._vad.residual = new Float32Array(0);
            this._vad.calibrating = true;
            this._vad.calibrationFrames = [];
            this._vad.voicedRunMs = 0;
            this._vad.silenceRunMs = 0;

            processor.onaudioprocess = (event) => {
                if (!this.isRecording || this.isPaused || !this.ongoingTranscription.enabled) return;
                const input = event.inputBuffer.getChannelData(0);
                // Append to residual
                const merged = new Float32Array(this._vad.residual.length + input.length);
                merged.set(this._vad.residual, 0);
                merged.set(input, this._vad.residual.length);
                this._vad.residual = merged;

                // Process in fixed-size frames
                while (this._vad.residual.length >= this._vad.frameSamples) {
                    const frame = this._vad.residual.subarray(0, this._vad.frameSamples);
                    const remainder = this._vad.residual.subarray(this._vad.frameSamples);
                    const carry = new Float32Array(remainder.length);
                    carry.set(remainder);
                    this._vad.residual = carry;
                    this._processVADFrame(frame, sampleRate);
                }
            };

            // Connect nodes; processor must be connected to run in some engines
            this.microphone.connect(processor);
            // Connect to destination with zero output to keep graph alive
            processor.connect(this.audioContext.destination);
            console.log('VAD: Processor initialized (frameSamples=', this._vad.frameSamples, ', sr=', sampleRate, ')');
        } catch (err) {
            console.error('Failed to setup VAD processor:', err);
            // Fallback to time-based chunking if VAD init fails
            setTimeout(() => {
                if (this.ongoingTranscription.enabled && this.isRecording) {
                    this.startChunkRecording();
                }
            }, 1000);
        }
    }

    _teardownVADProcessor() {
        try {
            if (this._vad.processor) {
                try { this._vad.processor.disconnect(); } catch {}
            }
        } catch {}
        this._vad.processor = null;
        this._vad.residual = new Float32Array(0);
        this._vad.state = null;
        this._vad.calibrating = false;
        this._vad.calibrationFrames = [];
        this._vad.voicedRunMs = 0;
        this._vad.silenceRunMs = 0;
        // Ensure UI switches back if needed
        if (this._vad.silenceIndicator) {
            UIHelpers.setText('#ongoing-transcription-status', 'Recording...');
        }
    }

    _processVADFrame(frame, sampleRate) {
        const frameMs = this._vad.frameMs;
        // Calibration phase: accumulate frames until target duration
        if (this._vad.calibrating) {
            this._vad.calibrationFrames.push(new Float32Array(frame));
            const calMs = this._vad.calibrationFrames.length * frameMs;
            if (calMs >= this._vad.calibrationTargetMs) {
                this._vad.state = this._vad.fn.calibrate(this._vad.calibrationFrames, sampleRate, { adaptive: this._vad.adaptive });
                this._vad.calibrating = false;
                this._vad.calibrationFrames = [];
                console.log('VAD: Calibration complete');
            }
            // During calibration, show Listening
            if (this._vad.silenceIndicator) {
                UIHelpers.setText('#ongoing-transcription-status', 'Listening...');
            }
            return;
        }
        const detectOpts = { sensitivity: this._vad.sensitivity, adaptive: this._vad.adaptive };
        if (this._vad.engine === 'webrtc') detectOpts.mode = this._vad.mode;
        const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const res = this._vad.fn.detect(frame, sampleRate, this._vad.state, detectOpts);
        const t1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const isSpeech = !!res.isSpeech;
        try {
            VADMetrics.onFrameDecision({ isSpeech, confidence: Math.max(0, Math.min(1, Number(res.confidence) || 0)), decisionMs: (t1 - t0) });
        } catch {}

        if (isSpeech) {
            this._vad.voicedRunMs += frameMs;
            this._vad.silenceRunMs = 0;

            // Start recorder on first speech frame to include onset; mark provisional until minSpeechMs reached
            if (!this._speech.active) {
                this._startVADChunkRecorder();
                this._speech.provisional = true;
                this._speech.voicedMs = 0;
                if (this._vad.silenceIndicator) {
                    UIHelpers.setText('#ongoing-transcription-status', 'Recording...');
                }
            }
            this._speech.voicedMs += frameMs;
            if (this._speech.provisional && this._speech.voicedMs >= this._vad.minSpeechMs) {
                this._speech.provisional = false;
            }
        } else {
            this._vad.voicedRunMs = 0;
            this._vad.silenceRunMs += frameMs;

            if (this._speech.active) {
                // Allow a hangover before stopping to avoid choppy cuts
                if (this._vad.silenceRunMs >= this._vad.hangoverMs) {
                    const shouldDrop = this._speech.provisional || this._speech.voicedMs < this._vad.minSpeechMs;
                    this._stopVADChunkRecorder(shouldDrop);
                    if (this._vad.silenceIndicator) {
                        UIHelpers.setText('#ongoing-transcription-status', 'Listening...');
                    }
                }
            } else {
                // Idle listening
                if (this._vad.silenceIndicator) {
                    UIHelpers.setText('#ongoing-transcription-status', 'Listening...');
                }
            }
        }
    }

    _startVADChunkRecorder() {
        try {
            this._speech.chunkNumber = (this.ongoingTranscription.chunkCount || 0) + 1;
            this.ongoingTranscription.chunkCount = this._speech.chunkNumber;

            const stream = this.mediaRecorder.stream;
            const chunkRecorder = new MediaRecorder(stream, { mimeType: this.getMimeType() });
            const chunkData = [];
            this._speech.chunkRecorder = chunkRecorder;
            this._speech.chunkData = chunkData;
            this._speech.active = true;
            this._speech.startMs = Date.now();

            chunkRecorder.ondataavailable = (event) => {
                if (event.data && event.data.size > 0) chunkData.push(event.data);
            };
            chunkRecorder.onstop = () => {
                const num = this._speech.chunkNumber;
                const drop = this._speech._dropOnStop === true;
                // Reset active BEFORE queueing next to avoid race
                this._speech.active = false;
                this._speech._dropOnStop = false;
                if (!drop && chunkData.length > 0) {
                    // Create blob and queue
                    const mimeType = this.getMimeType();
                    const chunkBlob = new Blob(chunkData, { type: mimeType });
                    if (chunkBlob.size >= 4096) {
                        console.log(`VAD chunk ${num} completed, enqueuing (${chunkBlob.size} bytes)`);
                        this.ongoingTranscription.chunkQueue.push({
                            chunkNumber: num,
                            blob: chunkBlob,
                            timestamp: Date.now(),
                        });
                    } else {
                        console.log(`VAD chunk ${num} too small (${chunkBlob.size} bytes), dropped`);
                    }
                } else {
                    console.log(`VAD chunk ${num} dropped (provisional/too short)`);
                }
            };
            chunkRecorder.start();
        } catch (err) {
            console.error('VAD: failed to start chunk recorder:', err);
        }
    }

    _stopVADChunkRecorder(drop) {
        try {
            if (this._speech.chunkRecorder && this._speech.chunkRecorder.state === 'recording') {
                this._speech._dropOnStop = !!drop;
                this._speech.chunkRecorder.stop();
            }
        } catch (err) {
            console.error('VAD: failed to stop chunk recorder:', err);
        } finally {
            if (drop) {
                try { VADMetrics.onDroppedChunk(); } catch {}
            }
            this._speech.voicedMs = 0;
            this._speech.provisional = false;
        }
    }

    /**
     * Add a completed chunk to the transcription queue
     */
    addChunkToQueue(chunkData, chunkNumber) {
        // Create blob from chunk data
        const mimeType = this.getMimeType();
        const chunkBlob = new Blob(chunkData, { type: mimeType });
        
        // Validate chunk size
        if (chunkBlob.size < 5120) { // At least 5KB
            console.log(`Chunk ${chunkNumber} too small (${chunkBlob.size} bytes), skipping`);
            return;
        }
        
        console.log(`Adding chunk ${chunkNumber} to queue (${chunkBlob.size} bytes)`);
        
        // Add to queue
        this.ongoingTranscription.chunkQueue.push({
            chunkNumber,
            blob: chunkBlob,
            timestamp: Date.now()
        });
        
        console.log(`Queue now has ${this.ongoingTranscription.chunkQueue.length} chunks waiting`);
    }

    /**
     * Decode a recorded chunk ArrayBuffer into mono Float32 PCM and sample rate.
     * Uses a temporary AudioContext for robust decoding.
     * @param {ArrayBuffer} arrayBuffer
     * @returns {Promise<{ mono: Float32Array, sampleRate: number }>}
     */
    async _decodeToMonoPCM(arrayBuffer) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) throw new Error('Web Audio API AudioContext not available');
        const ctx = new AC();
        try {
            const buf = await new Promise((resolve, reject) => {
                // Some Electron builds still require the callback style
                try {
                    const p = ctx.decodeAudioData(arrayBuffer.slice(0));
                    if (p && typeof p.then === 'function') {
                        p.then(resolve).catch(reject);
                    } else {
                        ctx.decodeAudioData(arrayBuffer.slice(0), resolve, reject);
                    }
                } catch (e) {
                    // Fallback to callback style on sync throw
                    ctx.decodeAudioData(arrayBuffer.slice(0), resolve, reject);
                }
            });
            const channels = buf.numberOfChannels || 1;
            const length = buf.length;
            const sampleRate = buf.sampleRate;
            if (length === 0) return { mono: new Float32Array(0), sampleRate };
            if (channels === 1) {
                return { mono: new Float32Array(buf.getChannelData(0)), sampleRate };
            }
            // Downmix to mono (average channels)
            const mono = new Float32Array(length);
            for (let ch = 0; ch < channels; ch++) {
                const data = buf.getChannelData(ch);
                for (let i = 0; i < length; i++) mono[i] += data[i];
            }
            for (let i = 0; i < length; i++) mono[i] /= channels;
            return { mono, sampleRate };
        } finally {
            try { await ctx.close(); } catch {}
        }
    }

    /**
     * Build segmentation options from current VAD config with sane defaults.
     */
    _getSegmentationOpts() {
        const v = this._vad || {};
        return {
            frameMs: 20,
            calibrationMs: Math.max(200, v.calibrationTargetMs || 800),
            sensitivity: typeof v.sensitivity === 'number' ? v.sensitivity : 0.6,
            minSpeechMs: Math.max(80, v.minSpeechMs || 240),
            minSilenceMs: Math.max(120, v.minSilenceMs || 350),
            leadInMs: Math.max(0, v.leadInMs || 200),
            hangoverMs: Math.max(0, v.hangoverMs || 250),
            adaptive: v.adaptive !== false,
            calibrate: v.fn?.calibrate,
            detect: v.fn?.detect,
            mode: v.mode,
        };
    }

    /**
     * Decode and segment a recorded chunk, then encode each voiced subsegment to WAV PCM16.
     * @param {ArrayBuffer} arrayBuffer
     * @returns {Promise<{ wavBuffers: ArrayBuffer[], segments: Array<{startMs:number,endMs:number}>, sampleRate: number }>} 
     */
    async _segmentChunkToWavs(arrayBuffer) {
        const { mono, sampleRate } = await this._decodeToMonoPCM(arrayBuffer);
        if (!mono || mono.length === 0) {
            return { wavBuffers: [], segments: [], sampleRate: 0 };
        }
        const opts = this._getSegmentationOpts();
        const segments = this._vad.enabled
            ? segmentPCM(mono, sampleRate, opts).segments
            : [{ startMs: 0, endMs: (mono.length / sampleRate) * 1000 }];
        if (!segments || segments.length === 0) {
            return { wavBuffers: [], segments: [], sampleRate };
        }
        const wavBuffers = [];
        for (const seg of segments) {
            const startIdx = Math.max(0, Math.floor((seg.startMs / 1000) * sampleRate));
            const endIdx = Math.min(mono.length, Math.floor((seg.endMs / 1000) * sampleRate));
            if (endIdx > startIdx) {
                const view = mono.subarray(startIdx, endIdx);
                try {
                    const wav = encodePCM16(view, sampleRate);
                    wavBuffers.push(wav);
                } catch (e) {
                    console.warn('Failed to encode segment to WAV, skipping:', e);
                }
            }
        }
        return { wavBuffers, segments, sampleRate };
    }

    /**
     * Start the background transcription worker
     */
    startTranscriptionWorker() {
        if (this.ongoingTranscription.processingQueue) {
            return; // Already running
        }
        
        this.ongoingTranscription.processingQueue = true;
        console.log('Started background transcription worker');
        
        // Process queue continuously
        this.processTranscriptionQueue();
    }

    /**
     * Background worker that processes the transcription queue
     */
    async processTranscriptionQueue() {
        const worker = {};
        this.transcriptionWorker = worker;
        while (this.transcriptionWorker === worker && this.ongoingTranscription.processingQueue && this.ongoingTranscription.enabled) {
            if (this.ongoingTranscription.chunkQueue.length === 0) {
                // No chunks to process, wait a bit
                await new Promise(resolve => setTimeout(resolve, 500));
                continue;
            }
            
            // Get next chunk from queue
            const queueItem = this.ongoingTranscription.chunkQueue.shift();
            console.log(`Processing chunk ${queueItem.chunkNumber} from queue (${this.ongoingTranscription.chunkQueue.length} remaining)`);
            
            const operation = this.statusController.beginTranscription(false);
            if (!operation) {
                this.ongoingTranscription.chunkQueue.unshift(queueItem);
                break;
            }
            try {
                // Convert blob to array buffer for segmentation
                const arrayBuffer = await queueItem.blob.arrayBuffer();

                // Decode, segment, and encode voiced subsegments to WAV
                const { wavBuffers, segments } = await this._segmentChunkToWavs(arrayBuffer);
                if (!wavBuffers || wavBuffers.length === 0) {
                    console.log(`🧊 Chunk ${queueItem.chunkNumber} had no voiced segments — skipped`);
                    try { VADMetrics.onDroppedChunk(); } catch {}
                    continue;
                }

                console.log(`✂️  Chunk ${queueItem.chunkNumber}: ${segments.length} voiced segment(s)`);
                segments.forEach((s, i) => {
                    console.log(`   • seg#${i + 1}: ${Math.round(s.startMs)}ms → ${Math.round(s.endMs)}ms`);
                });

                // Maintain rolling prompt context across subsegments
                let runningPrompt = this.generateContextPrompt();

                for (let i = 0; i < wavBuffers.length; i++) {
                    if (operation.canceled || this.transcriptionWorker !== worker || !this.ongoingTranscription.processingQueue) break;
                    try { VADMetrics.onSentSegment(1); } catch {}
                    const subResult = await window.electronAPI.transcribeAudio(wavBuffers[i], runningPrompt || null, { skipStore: true });
                    if (subResult.canceled) {
                        this.cancelOngoingTranscription();
                        this.statusController.updateStatus('Transcription stopped');
                        break;
                    }
                    if (!subResult.success) throw new Error(subResult.error || 'Background transcription failed');
                    const partial = subResult.partial === true || subResult.status === 'partial';
                    if (operation.canceled && !partial) break;
                    if (partial) {
                        this.ongoingTranscription.status = 'partial';
                        this.ongoingTranscription.partial = true;
                        this.ongoingTranscription.issues.push(...(Array.isArray(subResult.issues) ? subResult.issues : [])
                            .map(issue => ({ ...issue, chunkNumber: queueItem.chunkNumber, segmentNumber: i + 1 })));
                        if (subResult.resumeId && !this.ongoingTranscription.resumeIds.includes(subResult.resumeId)) {
                            this.ongoingTranscription.resumeIds.push(subResult.resumeId);
                        }
                        UIHelpers.setText('#ongoing-transcription-status', 'Partial transcription — review the flagged audio intervals');
                    }
                    if (subResult.text && subResult.text.trim()) {
                        const cleanText = subResult.text.trim();
                        console.log(`✓ Chunk ${queueItem.chunkNumber} seg ${i + 1}/${wavBuffers.length}: "${cleanText}"`);

                        // Treat each subsegment as an incremental chunk for UI continuity
                        this.ongoingTranscription.chunks.push(cleanText);

                        const sep = this.ongoingTranscription.transcriptionText ? ' ' : '';
                        this.ongoingTranscription.transcriptionText += sep + cleanText;

                        // Refresh display, bolds the latest segment
                        this.updateOngoingTranscriptionDisplay();

                        // Update prompt for next subsegment (rollover context)
                        runningPrompt = this.generateContextPrompt();
                    } else {
                        console.log(`Chunk ${queueItem.chunkNumber} seg ${i + 1}/${wavBuffers.length} returned empty (likely silence)`);
                    }
                }
                
            } catch (error) {
                if (operation.canceled) continue;
                console.error(`Error processing chunk ${queueItem.chunkNumber}:`, error);
                UIHelpers.setText('#ongoing-transcription-status', 'Error processing chunk - continuing...');
            } finally {
                this.statusController.endTranscription(operation);
            }
        }
        
        console.log('Background transcription worker stopped');
        if (this.transcriptionWorker === worker) {
            this.ongoingTranscription.processingQueue = false;
            this.transcriptionWorker = null;
        }
    }

    /**
     * Stop the background transcription worker
     */
    stopTranscriptionWorker() {
        console.log('Stopping background transcription worker');
        this.transcriptionWorker = null;
        this.ongoingTranscription.processingQueue = false;
    }

    /**
     * Stop ongoing transcription
     */
    cancelOngoingTranscription() {
        this.ongoingTranscription.enabled = false;
        this.stopOngoingTranscription();
        this.ongoingTranscription.chunkQueue = [];
        const checkbox = UIHelpers.getElementById('ongoing-transcription');
        if (checkbox) checkbox.checked = false;
        this.appState.setRecordingState({ ongoingTranscription: false });
    }

    stopOngoingTranscription() {
        console.log('Stopping ongoing transcription');
        
        // Stop current chunk recorder if active
        if (this.ongoingTranscription.currentChunkRecorder) {
            if (this.ongoingTranscription.currentChunkRecorder.state === 'recording') {
                this.ongoingTranscription.currentChunkRecorder.stop();
            }
            this.ongoingTranscription.currentChunkRecorder = null;
        }

        // Also stop VAD-controlled recorder if used
        if (this._speech?.chunkRecorder && this._speech.chunkRecorder.state === 'recording') {
            try { this._speech.chunkRecorder.stop(); } catch {}
            this._speech.active = false;
            this._speech.chunkRecorder = null;
        }
        // Tear down VAD processing graph
        this._teardownVADProcessor();
        
        // Stop the background worker
        this.stopTranscriptionWorker();
        
        // Reset smart chunking state
        this.ongoingTranscription.pendingStop = false;
        this.ongoingTranscription.chunkStartTime = null;
        
        UIHelpers.setText('#ongoing-transcription-status', 'Stopped');
        try { VADMetrics.endSession(); } catch {}
    }

    /**
     * Pause ongoing transcription
     */
    pauseOngoingTranscription() {
        console.log('Pausing ongoing transcription');
        
        // Stop current chunk recorder if active
        if (this.ongoingTranscription.currentChunkRecorder) {
            if (this.ongoingTranscription.currentChunkRecorder.state === 'recording') {
                this.ongoingTranscription.currentChunkRecorder.stop();
            }
            this.ongoingTranscription.currentChunkRecorder = null;
        }
        // Stop VAD recorder if active
        if (this._speech?.chunkRecorder && this._speech.chunkRecorder.state === 'recording') {
            try { this._speech.chunkRecorder.stop(); } catch {}
            this._speech.active = false;
            this._speech.chunkRecorder = null;
        }
        // Tear down processor during pause
        this._teardownVADProcessor();
        
        // Reset smart chunking state
        this.ongoingTranscription.pendingStop = false;
        this.ongoingTranscription.chunkStartTime = null;
        
        UIHelpers.setText('#ongoing-transcription-status', 'Paused');
    }

    /**
     * Resume ongoing transcription
     */
    resumeOngoingTranscription() {
        if (!this.ongoingTranscription.enabled) {
            return;
        }
        
        console.log('Resuming ongoing transcription');
        // If VAD is enabled, show Listening and re-setup processor; else Recording
        if (this._vad.enabled && this._vad.silenceIndicator) {
            UIHelpers.setText('#ongoing-transcription-status', 'Listening...');
            this._setupVADProcessor();
        } else {
            UIHelpers.setText('#ongoing-transcription-status', 'Recording...');
        }
        
        // Restart the background worker if needed
        this.startTranscriptionWorker();
        
        // If no VAD gating, resume time-based chunking
        if (!this._vad.enabled) {
            setTimeout(() => {
                if (this.ongoingTranscription.enabled && this.isRecording && !this.isPaused) {
                    this.startChunkRecording();
                }
            }, 1000);
        }
    }

    /**
     * Update recording UI based on current state
     */
    updateRecordingUI() {
        const modeSelector = UIHelpers.getElementById('capture-mode-select');
        if (modeSelector) modeSelector.disabled = this.isRecording;
        const indicator = UIHelpers.getElementById('record-indicator');
        const statusText = UIHelpers.getElementById('record-status-text');
        const startBtn = UIHelpers.getElementById('start-record-btn');
        const pauseBtn = UIHelpers.getElementById('pause-record-btn');
        const resumeBtn = UIHelpers.getElementById('resume-record-btn');
        const stopBtn = UIHelpers.getElementById('stop-record-btn');
        const saveBtn = UIHelpers.getElementById('save-record-btn');
        const transcribeBtn = UIHelpers.getElementById('transcribe-record-btn');
        const clearBtn = UIHelpers.getElementById('clear-record-btn');

        if (this.isRecording && !this.isPaused) {
            // Currently recording
            UIHelpers.addClass(indicator, 'recording');
            UIHelpers.removeClass(indicator, 'paused');
            UIHelpers.setText(statusText, 'Recording...');
            UIHelpers.hide(startBtn);
            UIHelpers.show(pauseBtn);
            UIHelpers.hide(resumeBtn);
            UIHelpers.show(stopBtn);
            UIHelpers.hide(saveBtn);
            UIHelpers.hide(transcribeBtn);
            UIHelpers.hide(clearBtn);
        } else if (this.isPaused) {
            // Recording paused
            UIHelpers.removeClass(indicator, 'recording');
            UIHelpers.addClass(indicator, 'paused');
            UIHelpers.setText(statusText, 'Paused');
            UIHelpers.hide(startBtn);
            UIHelpers.hide(pauseBtn);
            UIHelpers.show(resumeBtn);
            UIHelpers.show(stopBtn);
            UIHelpers.hide(saveBtn);
            UIHelpers.hide(transcribeBtn);
            UIHelpers.hide(clearBtn);
        } else if (this.recordingBlob) {
            // Recording completed
            UIHelpers.removeClass(indicator, 'recording');
            UIHelpers.removeClass(indicator, 'paused');
            UIHelpers.setText(statusText, 'Recording ready');
            UIHelpers.show(startBtn);
            UIHelpers.hide(pauseBtn);
            UIHelpers.hide(resumeBtn);
            UIHelpers.hide(stopBtn);
            UIHelpers.show(saveBtn);
            UIHelpers.show(clearBtn);
            UIHelpers.show(transcribeBtn);
        } else {
            // Ready to record
            UIHelpers.removeClass(indicator, 'recording');
            UIHelpers.removeClass(indicator, 'paused');
            UIHelpers.setText(statusText, 'Ready to record');
            UIHelpers.show(startBtn);
            UIHelpers.hide(pauseBtn);
            UIHelpers.hide(resumeBtn);
            UIHelpers.hide(stopBtn);
            UIHelpers.hide(saveBtn);
            UIHelpers.hide(transcribeBtn);
            UIHelpers.hide(clearBtn);
        }
    }

    /**
     * Handle recording completion
     */
    async finishRecording(mimeType) {
        try {
            await this._pendingAutoSave;
            if (this.recordingAutoSave.sessionId) await this.saveCurrentRecordingChunk();
            const audioBlob = new Blob(this.audioChunks, { type: mimeType });
            await this.handleRecordingComplete(audioBlob);
        } finally {
            this._finishingRecording = false;
        }
    }

    async handleRecordingComplete(audioBlob) {
        try {
            // Combine all saved chunks with the final recording
            const finalAudioBlob = await this.combineRecordingChunks(audioBlob);
            this.recordingBlob = finalAudioBlob;
            
            // Update state
            this.appState.setRecordingState({ blob: finalAudioBlob });
            
            // Show recording info
            this.showRecordingInfo(finalAudioBlob);
            
            // Update UI to show the recording buttons now that recordingBlob is set
            this.updateRecordingUI();
            
            // Auto-transcribe if enabled
            const recordingState = this.appState.getRecordingState();
            if (recordingState.autoTranscribe) {
                this.transcribeRecording();
            } else {
                this.statusController.updateStatus('Recording completed. Use the buttons below to save, transcribe, or clear the recording.');
            }
            
        } catch (error) {
            console.error('Error processing recording:', error);
            this.statusController.showError('Failed to assemble recording. Saved audio fragments were retained.');
        }
    }

    /**
     * Show recording information
     */
    showRecordingInfo(blob) {
        const recordingInfo = UIHelpers.getElementById('recording-info');
        const sizeElement = UIHelpers.getElementById('record-size');
        
        if (recordingInfo && sizeElement) {
            const sizeInMB = (blob.size / (1024 * 1024)).toFixed(2);
            UIHelpers.setText(sizeElement, `${sizeInMB} MB`);
            UIHelpers.show(recordingInfo);
        }
    }

    /**
     * Start recording timer
     */
    startRecordingTimer() {
        this.recordingTimer = setInterval(() => {
            const elapsed = Date.now() - this.recordingStartTime;
            const minutes = Math.floor(elapsed / 60000);
            const seconds = Math.floor((elapsed % 60000) / 1000);
            
            UIHelpers.setText('#record-time', 
                `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`);
            
            // Update estimated file size
            this.updateRecordingSize(elapsed);
        }, 1000);
    }

    /**
     * Stop recording timer
     */
    stopRecordingTimer() {
        if (this.recordingTimer) {
            clearInterval(this.recordingTimer);
            this.recordingTimer = null;
        }
    }

    /**
     * Update estimated recording size
     */
    updateRecordingSize(elapsed) {
        const recordingState = this.appState.getRecordingState();
        let bytesPerSecond;
        
        switch (recordingState.quality) {
        case 'high':
            bytesPerSecond = 176400; // 44.1kHz * 2 channels * 2 bytes
            break;
        case 'medium':
            bytesPerSecond = 44100; // 22kHz * 1 channel * 2 bytes
            break;
        case 'low':
            bytesPerSecond = 32000; // 16kHz * 1 channel * 2 bytes
            break;
        default:
            bytesPerSecond = 44100;
        }
        
        const estimatedBytes = (elapsed / 1000) * bytesPerSecond;
        const estimatedMB = (estimatedBytes / (1024 * 1024)).toFixed(2);
        
        UIHelpers.setText('#record-size', `~${estimatedMB} MB`);
    }

    /**
     * Get recording constraints based on quality setting
     */
    getRecordingConstraints() {
        const recordingState = this.appState.getRecordingState();
        const constraints = { audio: true };
        
        switch (recordingState.quality) {
        case 'medium':
            constraints.audio = {
                sampleRate: { ideal: 22050 },
                channelCount: { ideal: 1 },
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false
            };
            break;
        case 'low':
            constraints.audio = {
                sampleRate: { ideal: 16000 },
                channelCount: { ideal: 1 },
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false
            };
            break;
        default:
            // Fallback to basic audio constraints
            constraints.audio = {
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false
            };
            break;
        }
        
        return constraints;
    }

    /**
     * Get appropriate MIME type for recording
     */
    getMimeType() {
        const recordingState = this.appState.getRecordingState();
        const format = recordingState.format;
        
        if (format === 'webm' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
            return 'audio/webm;codecs=opus';
        } else if (MediaRecorder.isTypeSupported('audio/wav')) {
            return 'audio/wav';
        } else if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
            return 'audio/webm;codecs=opus';
        } else if (MediaRecorder.isTypeSupported('audio/mp4')) {
            return 'audio/mp4';
        } else {
            return 'audio/webm';
        }
    }

    getRecordingExtension(mimeType = this.getMimeType()) {
        const type = mimeType.split(';')[0].toLowerCase();
        const extensions = { 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/wav': 'wav' };
        if (!extensions[type]) throw new Error(`Unsupported recording type: ${mimeType}`);
        return extensions[type];
    }

    // ============================================================================
    // VISUALIZATION METHODS
    // ============================================================================

    /**
     * Initialize audio visualization canvas
     */
    initializeVisualization() {
        const canvas = UIHelpers.getElementById('audio-visualizer');
        if (!canvas) return;
        
        const ctx = canvas.getContext('2d');
        
        // Clear canvas
        ctx.fillStyle = '#f7fafc';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        
        // Draw placeholder text - compact for corner visualization
        ctx.fillStyle = '#a0aec0';
        ctx.font = '14px Arial';
        ctx.textAlign = 'center';
        if (canvas.width < 400) {
            // Compact message for corner visualization
            ctx.fillText('🎵 Audio waveform', canvas.width / 2, canvas.height / 2);
        } else {
            // Full message for larger canvas
            ctx.fillText('Audio visualization will appear here during recording', canvas.width / 2, canvas.height / 2);
        }
    }

    /**
     * Start audio visualization
     */
    startVisualization() {
        if (!this.analyser) return;
        
        const canvas = UIHelpers.getElementById('audio-visualizer');
        if (!canvas) return;
        
        const ctx = canvas.getContext('2d');
        const width = canvas.width;
        const height = canvas.height;
        
        const draw = () => {
            if (!this.isRecording || this.isPaused) return;
            
            this.animationId = requestAnimationFrame(draw);
            
            this.analyser.getByteFrequencyData(this.dataArray);
            
            // Clear canvas
            ctx.fillStyle = '#f7fafc';
            ctx.fillRect(0, 0, width, height);
            
            // Draw frequency bars
            const barWidth = width / this.dataArray.length * 2.5;
            let barHeight;
            let x = 0;
            
            for (let i = 0; i < this.dataArray.length; i++) {
                barHeight = (this.dataArray[i] / 255) * height * 0.8;
                
                const hue = (i / this.dataArray.length) * 360;
                ctx.fillStyle = `hsl(${hue}, 70%, 60%)`;
                
                ctx.fillRect(x, height - barHeight, barWidth, barHeight);
                x += barWidth + 1;
            }
            
            // Update audio level meter
            this.updateAudioLevel();
        };
        
        draw();
    }

    /**
     * Stop audio visualization
     */
    stopVisualization() {
        if (this.animationId) {
            cancelAnimationFrame(this.animationId);
            this.animationId = null;
        }
        
        // Reset visualization
        this.initializeVisualization();
        
        // Reset audio level
        UIHelpers.setStyle('#audio-level-bar', 'width', '0%');
        UIHelpers.setText('#audio-level-text', '0%');
    }

    /**
     * Update audio level meter
     */
    updateAudioLevel() {
        if (!this.analyser) return;
        
        this.analyser.getByteFrequencyData(this.dataArray);
        if (this.systemAnalyser) {
            this.systemAnalyser.getByteFrequencyData(this.systemSamples);
            const level = Math.round(Math.max(...this.systemSamples) * 100 / 255);
            UIHelpers.setText('#system-level', 'System ' + level + '%');
        }

        // Calculate average volume
        let sum = 0;
        for (let i = 0; i < this.dataArray.length; i++) {
            sum += this.dataArray[i];
        }
        const average = sum / this.dataArray.length;
        const percentage = Math.round((average / 255) * 100);
        
        // Store current level for smart chunking
        this.currentAudioLevel = percentage;
        
        // Update UI
        UIHelpers.setStyle('#audio-level-bar', 'width', `${percentage}%`);
        UIHelpers.setText('#audio-level-text', `${percentage}%`);
        
        // Check if we should stop a pending chunk during quiet moment
        this.checkSmartChunkStop();
    }

    /**
     * Get current audio level percentage (0-100)
     */
    getCurrentAudioLevel() {
        return this.currentAudioLevel || 0;
    }

    /**
     * Check if we should stop the current chunk during a quiet moment
     */
    checkSmartChunkStop() {
        if (!this.ongoingTranscription.pendingStop || !this.ongoingTranscription.currentChunkRecorder) {
            return;
        }
        
        const currentLevel = this.getCurrentAudioLevel();
        const isQuiet = currentLevel < this.ongoingTranscription.audioLevelThreshold;
        const chunkAge = Date.now() - this.ongoingTranscription.chunkStartTime;
        const maxTimeReached = chunkAge >= (this.ongoingTranscription.chunkDuration * 1000 + this.ongoingTranscription.maxExtensionTime);
        
        if (isQuiet || maxTimeReached) {
            const reason = isQuiet ? `quiet moment (${currentLevel}% < ${this.ongoingTranscription.audioLevelThreshold}%)` : 'max extension time reached';
            console.log(`✂️ Smart stop: ${reason}, chunk age: ${Math.round(chunkAge/1000)}s`);
            
            // Stop the current chunk
            if (this.ongoingTranscription.currentChunkRecorder.state === 'recording') {
                this.ongoingTranscription.currentChunkRecorder.stop();
            }
            this.ongoingTranscription.pendingStop = false;
        }
        // Reduced logging - only log every 500ms while waiting
        else if (!this.lastWaitingLog || Date.now() - this.lastWaitingLog > 500) {
            console.log(`⏳ Waiting for quiet moment: ${currentLevel}% (need < ${this.ongoingTranscription.audioLevelThreshold}%)`);
            this.lastWaitingLog = Date.now();
        }
    }

    // ============================================================================
    // AUTO-SAVE METHODS
    // ============================================================================

    /**
     * Initialize auto-save session
     */
    async initializeAutoSaveSession() {
        this.recordingAutoSave.sessionId = null;
        this.recordingAutoSave.chunkIndex = 0;
        this.recordingAutoSave.savedChunks = [];
        const recordingState = this.appState.getRecordingState();
        if (!recordingState.enableAutoSave) {
            console.log('Auto-save disabled');
            return;
        }

        try {
            const paths = await window.electronAPI.getAppPaths();
            const session = await window.electronAPI.startRecordingChunkSession();
            if (!session || !session.success || typeof session.sessionId !== 'string') {
                throw new Error((session && session.error) || 'Failed to create recording auto-save session');
            }
            this.recordingAutoSave.sessionId = session.sessionId;
            
            // Store temp directory path
            this.recordingAutoSave.tempDirectory = paths.temp;
            
            console.log(`Auto-save session initialized: ${this.recordingAutoSave.sessionId}`);
        } catch (error) {
            console.error('Failed to initialize auto-save session:', error);
            // Disable auto-save if initialization fails
            this.appState.setRecordingState({ enableAutoSave: false });
        }
    }

    /**
     * Start auto-save timer
     */
    startAutoSaveTimer() {
        const recordingState = this.appState.getRecordingState();
        if (!recordingState.enableAutoSave) {
            return;
        }

        this.recordingAutoSave.autoSaveTimer = setInterval(async () => {
            try {
                await this.saveCurrentRecordingChunk();
            } catch (error) {
                console.error('Auto-save failed:', error);
            }
        }, recordingState.autoSaveInterval || 60000);

        console.log(`Auto-save timer started (interval: ${recordingState.autoSaveInterval || 60000}ms)`);
    }

    /**
     * Stop auto-save timer
     */
    stopAutoSaveTimer() {
        if (this.recordingAutoSave.autoSaveTimer) {
            clearInterval(this.recordingAutoSave.autoSaveTimer);
            this.recordingAutoSave.autoSaveTimer = null;
            console.log('Auto-save timer stopped');
        }
    }

    /**
     * Save current recording chunk
     */
    async saveCurrentRecordingChunk() {
        if (this._pendingAutoSave) return this._pendingAutoSave;
        this._pendingAutoSave = this._saveRecordingChunk();
        try {
            await this._pendingAutoSave;
        } finally {
            this._pendingAutoSave = null;
        }
    }

    async _saveRecordingChunk() {
        const recordingState = this.appState.getRecordingState();
        if (!recordingState.enableAutoSave || !this.audioChunks.length) {
            return;
        }

        try {
            // Create a blob from current chunks
            const chunks = this.audioChunks.slice();
            const chunkBlob = new Blob(chunks, { type: this.getMimeType() });
            const arrayBuffer = await chunkBlob.arrayBuffer();
            
            // Generate chunk filename
            const chunkFilename = `${this.recordingAutoSave.sessionId}_chunk_${this.recordingAutoSave.chunkIndex.toString().padStart(3, '0')}.${this.getRecordingExtension()}`;
            
            // Save chunk using Electron API
            const result = await window.electronAPI.saveRecordingChunk(arrayBuffer, chunkFilename);
            
            if (result.success && typeof result.filePath === 'string' && result.filePath.length > 0) {
                // Track saved chunk
                this.recordingAutoSave.savedChunks.push({
                    filename: chunkFilename,
                    filePath: result.filePath,
                    size: arrayBuffer.byteLength,
                    timestamp: Date.now(),
                    chunkIndex: this.recordingAutoSave.chunkIndex,
                    originalChunksCount: chunks.length
                });
                
                this.recordingAutoSave.chunkIndex++;
                
                // Clear processed chunks from memory
                this.audioChunks.splice(0, chunks.length);
                
                // Update status to show auto-save progress
                this.statusController.updateStatus(`Recording... (Auto-saved ${this.recordingAutoSave.savedChunks.length} chunks)`);
            } else {
                throw new Error(result.error || 'Recording chunk was not saved');
            }
        } catch (error) {
            console.error('Failed to save recording chunk:', error);
            // Don't disable auto-save on single failure, just log it
        }
    }

    /**
     * Combine recording chunks with final audio
     */
    async combineRecordingChunks(finalAudioBlob) {
        if (this.recordingAutoSave.savedChunks.length === 0) {
            return finalAudioBlob;
        }

        try {
            console.log(`Combining ${this.recordingAutoSave.savedChunks.length} saved chunks with final recording`);
            
            const chunkBlobs = [];
            
            // Load all saved chunks
            for (const chunkInfo of this.recordingAutoSave.savedChunks) {
                const chunkData = await window.electronAPI.loadRecordingChunk(chunkInfo.filePath);
                if (!chunkData) {
                    throw new Error(`Failed to load chunk ${chunkInfo.filename}: no data returned`);
                }
                chunkBlobs.push(new Blob([chunkData], { type: this.getMimeType() }));
            }
            
            // Add final recording blob
            chunkBlobs.push(finalAudioBlob);
            
            // Combine all blobs
            const combinedBlob = new Blob(chunkBlobs, { type: this.getMimeType() });
            
            return combinedBlob;
        } catch (error) {
            console.error('Error combining recording chunks:', error);
            throw error;
        }
    }

    /**
     * Clean up auto-save files
     */
    async cleanupAutoSaveFiles(snapshot = {
        sessionId: this.recordingAutoSave.sessionId,
        savedChunks: this.recordingAutoSave.savedChunks.slice()
    }) {
        if (snapshot.savedChunks.length === 0) {
            return;
        }

        console.log(`Cleaning up ${snapshot.savedChunks.length} auto-save files`);
        
        const failedChunks = [];
        for (const chunkInfo of snapshot.savedChunks) {
            try {
                await window.electronAPI.deleteRecordingChunk(chunkInfo.filePath);
            } catch (error) {
                console.error(`Failed to delete chunk ${chunkInfo.filename}:`, error);
                failedChunks.push(chunkInfo);
            }
        }

        const deletedCount = snapshot.savedChunks.length - failedChunks.length;
        console.log(`Deleted ${deletedCount} chunks, ${failedChunks.length} failed`);

        if (failedChunks.length > 0) {
            console.warn('Some auto-save files could not be deleted:', failedChunks);
        }

        if (this.recordingAutoSave.sessionId === snapshot.sessionId) {
            const failedChunkSet = new Set(failedChunks);
            const deletedChunkSet = new Set(snapshot.savedChunks.filter(chunk => !failedChunkSet.has(chunk)));
            this.recordingAutoSave.savedChunks = this.recordingAutoSave.savedChunks.filter(chunk => !deletedChunkSet.has(chunk));

            if (this.recordingAutoSave.savedChunks.length === 0) {
                this.recordingAutoSave.chunkIndex = 0;
                this.recordingAutoSave.sessionId = null;
            }
        }
    }

    /**
     * Handle recording state changes from app state
     */
    handleRecordingStateChange(data) {
        // Update UI when recording state changes
        if (data.isRecording !== undefined || data.isPaused !== undefined) {
            this.updateRecordingUI();
        }
    }

    /**
     * Get current recording state
     */
    getCurrentState() {
        return {
            isRecording: this.isRecording,
            isPaused: this.isPaused,
            recordingBlob: this.recordingBlob,
            recordingStartTime: this.recordingStartTime
        };
    }

    /**
     * Reset recording state
     */
    reset() {
        // Stop recording if active
        if (this.isRecording) {
            this.stopRecording();
        }

        // Clean up state
        this.recordingBlob = null;
        this.isRecording = false;
        this.isPaused = false;
        this.recordingStartTime = null;

        // Update app state
        this.appState.setRecordingState({
            isRecording: false,
            isPaused: false,
            blob: null,
            startTime: null
        });

        // Update UI
        this.updateRecordingUI();
    }

    /**
     * Destroy the controller and clean up resources
     */
    destroy() {
        this.unsubscribeCalls?.();
        // Stop recording if active
        this.reset();

        // Clean up timers
        this.stopRecordingTimer();
        this.stopAutoSaveTimer();
        this.stopVisualization();

        // Clean up audio context
        if (this.audioContext) {
            this.audioContext.close();
        }

        console.log('RecordingController destroyed');
    }
}
