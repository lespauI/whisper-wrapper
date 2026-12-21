# Whisper Wrapper
***Disclaimer! This project is 100% AI-generated with [Zencoder.ai](https://zencoder.ai/)***

A Node.js desktop application that provides a user-friendly interface for OpenAI's Whisper speech-to-text model. This application allows you to transcribe audio and video files, as well as record audio directly for transcription.

## Features

- **File Upload**: Upload audio and video files for transcription
- **Audio Recording**: Record audio directly within the application
- **Markdown Formatting**: View and edit transcriptions with Markdown formatting
- **Export Options**: Download transcriptions in various formats
- **Local Processing**: Whisper transcribes on your machine. Optional Codex and Claude actions send text to the selected provider.
- **Initial Prompt**: Provide custom vocabulary or context to improve transcription accuracy
- **Silence/Noise Detection (VAD)**: Real‑time gating and offline segmentation to skip silence/noise and reduce hallucinations (configurable engine and modes)
- **System Audio Capture (Loopback)**: Capture audio playing through your speakers — record meetings, video calls, or any system audio — in addition to or instead of microphone input
- **GPU Acceleration**: Hardware-accelerated transcription via Metal (Apple Silicon), CoreML, CUDA (NVIDIA), or Vulkan — delivering 3–5× speedup over CPU-only processing
- **Synced Audio Playback**: Integrated audio player in the Transcription tab with real-time segment highlighting, click-to-seek, and adjustable playback speed

## Getting Started

### Prerequisites

- Node.js (v16 or higher)
- npm (v8 or higher)
- FFmpeg and ffprobe on your PATH for audio processing and transcription checkpoints

### Installation

1. Clone the repository:
   ```bash
   git clone https://github.com/yourusername/whisper-wrapper.git
   cd whisper-wrapper
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

3. Set up local Whisper with `npm run setup-whisper` on macOS or Linux, or `npm run setup-whisper:windows` on Windows.

4. Start the application:
   ```bash
   npm start
   ```

## Usage

### Transcribing Files

1. Click the "Upload" button or drag and drop a file into the designated area
2. Select an audio or video file from your computer
3. Wait for the transcription to complete
4. View and edit the transcription in the editor
5. Download the transcription using the "Download" button

### Recording Audio

1. Click the "Record" button to start recording
2. Speak clearly into your microphone
3. Click "Stop" when finished
4. Wait for the transcription to complete
5. View and edit the transcription in the editor
6. Download the transcription using the "Download" button

### Stopping and Resuming a Transcription

- Use **Stop transcription** to stop a file or recording transcription. When a partial result is available, the app saves it to the Library.
- Open the partial result in **Library** and select **Resume** when that button is available. The app reuses valid checkpoints from the original job.
- Review any flagged audio intervals before using the transcript. TXT, Markdown, and JSON exports preserve the partial status and the list of affected intervals.
- Use **Save Recording** to keep the original audio separately. Recovery of orphaned recording fragments after an unexpected exit is currently limited to diagnostics.

### Recording calls with headphones

In **Record Audio**, select **Microphone + System audio**. The app remembers your choice. When someone else speaks, check the **System** percentage. It measures the computer output separately from the mixed recording. The recording includes other apps and notification sounds too.

On macOS, allow microphone and screen/system audio recording when prompted. Restart the app after changing permissions. See [system audio capture](docs/features/system-audio-capture.md) for troubleshooting.

### Yab meeting detection

Enable **Detect meetings in Yab** under **Record Audio**. Install the `yab` command from Yab Settings → Developers and enable agent access. No extension is needed. While Whisper Wrapper is open, it checks the active tab every ten seconds. A Google Meet, Zoom or Teams meeting URL can trigger the prompt even in the lobby. Background tabs and desktop meeting clients do not trigger it.

When a new meeting is detected, a small reminder appears above other windows on the display with your pointer. It leaves keyboard focus in your current app. Choose **Записать** to open Whisper Wrapper and record your microphone and all system audio, or **Пропустить** to dismiss it. The reminder closes when you start recording manually, leave the meeting tab or turn detection off. If the popup fails to load, the app tries a desktop notification.

Returning to the same meeting restores the in-app banner without repeating the popup within 30 minutes. You can also click **Record mic + system audio** in that banner.

While recording a detected meeting, Whisper Wrapper tracks its original Yab tab even when you switch tabs. Closing it prompts you at the next check. If the tab stays open, another local check prompts after 60 seconds without sustained speech in the recorded audio. Brief sounds such as a cough usually do not restart the timer. The detector looks for at least 1.25 seconds of voice activity with gaps under half a second. Music or sustained noise can affect it. Pausing resets the timer.

Choose **Остановить** to finish the recording or **Продолжить** to start a fresh minute. Recording continues while the prompt is open. If conversation resumes, the silence prompt disappears. This works independently of ongoing transcription.

### Codex in the Library

Sign in with `codex login` and check `codex login status`. Choose a call in **Library**. Both actions send the stored transcript to Codex on demand.

The Library remembers the summary model and knowledge model separately on this device. It lists models from `codex debug models`. The default is `gpt-6.2-sol`. A saved selection takes priority over `meetingNotes.codexModel` and the default. If the catalog is unavailable, the app keeps your selection and shows a warning.

Expand **Промпт для саммари** or **Промпт для базы** to see the application prompt including the transcript before sending. Select a domain first for the knowledge preview. Previewing reads local data and does not submit a model request. The prompt templates live in [callLibrary.js](src/services/callLibrary.js).

- **Саммари · Codex** replaces the saved summary while keeping the title and tags. Quick summaries use the transcript language.
- **Загрузка в базу** lists active domains in `~/workspace/knowledge`. Choose one, optionally give a meeting date, participants and series, then click **Сохранить через Codex**. Resume incomplete calls first.

The upload uses your local `knowledge-call` skill and `bin/kb` CLI. Codex reads relevant domain context and drafts an English meeting entry. The app verifies selected quotations against the transcript, adds them as a source, and creates a reference or adds to an existing meeting series. The app uses `kb plan` and `kb apply` for the write, then runs indexing and lint. If indexing fails after the save, the Library shows a warning and the saved path. Run `bin/kb index --embed` from the vault to retry indexing.

### Ongoing Transcription with Silence/Noise Detection

- Enable "Ongoing transcription" in the Recording tab for streaming updates.
- During silence/noise the app shows "Listening…" and avoids sending audio to Whisper.
- Speech triggers chunking with lead‑in; sustained silence stops the chunk with hangover.
- Only voiced subsegments are sent to Whisper — reducing hallucinations from quiet parts.

Configure under Settings:
- VAD Engine: `energy` (default) or `webrtc`
- VAD Mode: `conservative`, `balanced` (default), or `aggressive`

More details and guidance: `docs/features/ongoing-transcription-silence-detection.md`

### GPU / Hardware Acceleration

Enable faster transcription by selecting a hardware backend in Settings → **Performance**:

| Backend | Platform | Speedup |
|---------|----------|---------|
| **Metal** | macOS (Apple Silicon) | 3–5× |
| **CoreML** | macOS (Apple Neural Engine) | Best on Apple Silicon |
| **CUDA** | Windows/Linux (NVIDIA GPU) | Significant |
| **Vulkan** | Windows/Linux (AMD/Intel GPU) | Broad GPU support |
| **CPU only** | All platforms | Baseline |

The app **auto-detects** the best backend on startup. If a selected backend is unsupported by the whisper.cpp binary, the app falls back automatically (CUDA → Vulkan → CPU).

Configure under Settings → **Performance**:
- **Hardware acceleration** toggle (enabled by default)
- **Acceleration backend** dropdown (`Auto-detect` / `Metal` / `CoreML` / `CUDA` / `Vulkan` / `CPU only`)
- **Thread count** — number of CPU threads used during inference

More details: `docs/features/gpu-acceleration.md`

### Synced Audio Playback

Review transcriptions while listening to the original audio without leaving the app.

1. Open the **Transcription** tab after transcribing a file or recording.
2. The audio player bar appears automatically at the bottom of the transcript area.
3. Click **Play** to start; the active transcript segment is highlighted and scrolled into view.
4. Drag the **seek slider** or click any transcript segment to jump to that point in the audio.
5. Use the **speed selector** to slow down or speed up playback (0.5× – 2×).

The audio source is saved with each library entry and reloads automatically when switching between transcriptions.

More details: `docs/features/audio-playback.md`

### Using Initial Prompt for Better Accuracy

You can provide an initial prompt to help the transcription model better recognize specific terms, names, or context:

1. Open the Settings panel
2. Enter your custom vocabulary or context in the "Initial Prompt" field
3. Save the settings
4. Transcribe your audio or video file

The initial prompt will guide the model to better recognize specialized terminology, proper names, or domain-specific vocabulary. For example:

- For medical transcriptions: "Patient John Smith, diagnosis hypertension, medication lisinopril"
- For technical discussions: "JavaScript, React, Node.js, API, frontend, backend, database"
- For business meetings: "Acme Corporation, quarterly report, fiscal year, shareholders, CEO Jane Doe"

## Supported File Formats

### Audio
- MP3
- WAV
- M4A
- FLAC
- OGG

### Video
- MP4
- MOV
- AVI
- MKV
- WEBM

## Architecture

The application follows a client-side MVC architecture with the following components:

- **UI Layer**: Web interface and components
- **Service Layer**: File processing, recording, and transcription services
- **Data Layer**: File storage and configuration management

For more details, see the [architecture documentation](./.architecture/whisper-wrapper/).

VAD design and integration details: `docs/architecture/vad-silence-detection-implementation.md`

## Development Status

### ✅ Phase 1: Project Setup and Basic Structure (COMPLETED)
- ✅ Project initialization and dependencies
- ✅ Electron application shell with main and renderer processes
- ✅ Basic UI with tabbed interface (Upload, Record, Transcription)
- ✅ Service layer foundation (File, Recording, Transcription, Export services)
- ✅ Configuration system with electron-store
- ✅ Development tools setup (ESLint, Prettier, Jest)
- ✅ Build and packaging scripts
- ✅ Basic test suite

### ✅ Phase 2: Core Functionality (COMPLETED)
- ✅ File upload and processing implementation
- ✅ Whisper API integration
- ✅ Error handling and validation
- ✅ IPC communication system
- ✅ Native file dialogs and drag-and-drop
- ✅ Real-time transcription progress
- ✅ Settings management with API key validation

### ✅ Phase 3: Recording Functionality (COMPLETED)
- ✅ Audio capture using Web Audio API
- ✅ Recording controls and visualization
- ✅ Audio processing and storage
- ✅ Recording service with pause/resume functionality
- ✅ Recording settings and quality management
- ✅ Recording history and validation
- ✅ Integration tests for recording workflow

### ✅ Phase 4: Transcription Display and Editing (COMPLETED)
- ✅ Enhanced transcription display with real-time editing
- ✅ Auto-save functionality with 2-second delay
- ✅ Undo/redo system with 50-step history management
- ✅ Find & replace with case-insensitive search
- ✅ Export options (TXT, Markdown, JSON formats)
- ✅ Keyboard shortcuts for productivity
- ✅ Word and character count display
- ✅ Draft persistence across sessions
- ✅ Copy to clipboard functionality
- ✅ Comprehensive testing (33 tests passing)

### ✅ Phase 5: System Audio Capture (COMPLETED)
- ✅ `get-audio-sources` IPC handler using Electron `desktopCapturer`
- ✅ Audio source selector (mic only / system only / both) in Recording tab
- ✅ Web Audio API mixing for combined mic + system audio with clipping prevention
- ✅ `captureMode` config key persisted via `electron-store`
- ✅ macOS informational message for BlackHole requirement
- ✅ VAD works correctly across all capture modes

### ✅ Phase 6: Synced Audio Playback (COMPLETED)
- ✅ Audio player bar in Transcription tab (play/pause, seek slider, time display, speed selector)
- ✅ `audio:readFile` IPC handler serving local audio as a data URL
- ✅ Real-time segment highlighting on `timeupdate` with auto-scroll
- ✅ Click-to-seek on transcript segments (and words when word timestamps are enabled)
- ✅ `audioFilePath` persisted in library; auto-reloaded when switching entries
- ✅ Player hidden gracefully when no audio source is available
- ✅ Unit tests for segment lookup by timestamp and `transcriptionStoreService` audio path persistence

### 📋 Phase 7: UI Refinement and Testing (PLANNED)
- UI polish and animations
- Comprehensive testing
- Performance optimization
- Accessibility improvements

## Development

### Project Structure

```
whisper-wrapper/
├── src/                # Source code
│   ├── main/           # Electron main process
│   ├── renderer/       # Electron renderer process
│   ├── services/       # Service layer
│   ├── utils/          # Utility functions
│   └── config/         # Configuration
├── tests/              # Test files
└── ...
```

### API Usage

You can use the LocalWhisperService programmatically in your own code:

```javascript
const { LocalWhisperService } = require('./src/services/localWhisperService');

// Initialize the service
const whisperService = new LocalWhisperService();

// Set an initial prompt with specialized vocabulary
whisperService.setInitialPrompt("Technical terms: Node.js, JavaScript, React, Redux, TypeScript, API");

// Transcribe a file (with optional GPU acceleration)
async function transcribeMyFile() {
  try {
    const result = await whisperService.transcribeFile('/path/to/audio.mp3', {
      model: 'medium',
      language: 'en',
      translate: false,
      threads: 4,
      hardwareAcceleration: true,  // enable GPU acceleration
      gpuBackend: 'auto'           // 'auto' | 'metal' | 'coreml' | 'cuda' | 'vulkan' | 'cpu'
    });
    
    console.log('Transcription:', result.text);
    console.log('Segments:', result.segments);
  } catch (error) {
    console.error('Transcription failed:', error);
  }
}

transcribeMyFile();
```

### Available Scripts

In the project directory, you can run:

#### `npm start`

Runs the app in development mode.

#### `npm test`

Launches the test runner.

#### `npm run build`

Builds the app for production to the `dist` folder.

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add some amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## Acknowledgments

- [OpenAI Whisper](https://openai.com/research/whisper) for the speech recognition model
- [Electron](https://www.electronjs.org/) for the desktop application framework
- [FFmpeg](https://ffmpeg.org/) for audio/video processing
