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

### Optional GigaAM v4 on Apple Silicon

To add [GigaAM v4 RNN-T via MLX](https://github.com/aystream/gigaam-mlx) on a Mac with Python 3.12, Git, FFmpeg and macOS sandbox-exec, run the following command from the project directory.

```bash
bash scripts/setup-gigaam.sh
```

Setup downloads the Python runtime packages from GitHub and PyPI and verifies the recognition and voice detection files from Hugging Face. It keeps the virtual environment and weights in `~/Library/Application Support/Whisper Wrapper/gigaam-v4-mlx`. It does not install PyTorch or change the selected Whisper model.

In **Профили → Модель**, choose **GigaAM v4 (MLX)** for the current task. To change the global model, open **Общие настройки → Движок**, select **GigaAM v4 (MLX · RU / EN)** and save. GigaAM recognizes Russian and English automatically on the Mac. It uses its own voice detection and Apple GPU settings. Select a Whisper model again to restore the language, translation, prompt and performance controls.

The app starts the MLX decoder and its FFmpeg child with network access denied. Missing weights require running setup again. Optional AI refinement and summaries have separate provider settings.

## Usage

### Whisper Studio prototype on macOS

Run `npm run start:studio` from the prototype checkout. This builds the renderer and starts Electron with a separate profile in `~/Library/Application Support/Whisper Studio`. The library and application configuration live under this checkout's `data/`. Saved profiles, notes, collections, stars, task progress, AI templates and AI history live in the Electron profile. Keep both directories if you want to retain your work.

- **Импорт** accepts multiple audio and video files. Use **Параметры** to configure the queue or select one file for separate settings. Profiles can be saved and duplicated. Install missing Whisper models in the general settings.
- **Запись** offers microphone, system audio or both. On macOS you can pause, resume and stop from the menu bar. Automatic Codex summaries are off by default. Enabling them sends the completed recording transcript to Codex after local transcription.
- The activity bar in **Библиотека** lets you cancel queued or running proofreading, summary generation or knowledge note preparation for the selected material. Canceling stops further requests and keeps existing versions. It cannot retract text already sent to Codex or interrupt a write once it starts. If recording or transcription blocks another run, **Новый запуск** offers the corresponding stop control.
- While Codex is proofreading, **Новый запуск** shows the step and part number blocking another run on that material. The terminal logs each step and the time spent waiting for the current response every 30 seconds. Each Codex request has a 10-minute timeout. A transcript can require several requests for proofreading, verification and retries.
- To proofread a saved transcript, open **Библиотека → Текст → Вычитать в Codex**. Choose the model and reasoning level, then click **Отправить текст в Codex**. This sends the complete, saved primary text only. It works without the audio file. The result becomes the primary version, keeping earlier versions and navigation from the source timestamps when available. To work from another version, first select it in **Версии**.
- **Отправить текст в Codex для вычитки** is off by default. Enable it before starting a recording, submitting an import queue or creating a full version in **Новый запуск**. For a repeat run, Codex receives only the new transcript. Successful proofreading makes the corrected version primary and keeps both the raw result and all earlier versions. The three checkboxes reset on restart and share a saved model and reasoning level (defaults to gpt-6-luna with Extra High). Only completed, nonempty transcripts go to Codex for proofreading. Audio stays local to this step. Studio removes explicit noise markers. Codex formats the transcript and can correct recognition errors supported by context, including phonetic spellings of technical terms. Studio checks digits, selected symbols and negations locally. If words change, a separate request to the selected Codex model compares that fragment with the original for meaning and factual consistency. This costs extra time and tokens. When a long passage fails a check, Studio retries shorter fragments and keeps the original wording wherever a correction cannot be verified. Unclear speech markers stay in the text without prompting for manual review. A failed request or a result with no verified fragments leaves the original version selected. The original with timestamps remains available in **Версии**. Automatic summaries use the primary text after proofreading, including the original if proofreading fails.
- **Библиотека** supports transcript search, dates, types, tags and collections. Imported media stays at the original path. Moving it disables playback and repeat processing. Supported recordings are stored alongside their transcripts in `data/transcriptions/`. Deleting an entry also deletes the managed recording and versions. Imported files are left in place.
- **Текст** links timestamped segments to playback. **Редактор** lets you edit and export text. A saved edit or new run creates a separate version. In **Версии**, compare versions and choose which one is primary. A previous summary is marked when its source differs from the primary.
- **AI-студия** runs a prompt on a selected version via Codex, Claude or Ollama. Review the provider, model and prompt before confirming remote processing. **Спросить по материалам** sends up to eight selected primary texts and the question history to Sol after confirmation. The answers link to verified quotes. **Задачи по встречам** collects tasks from Russian and English summaries.

### Stopping and Resuming a Transcription

- Use **Stop transcription** to stop a file or recording transcription. When a partial result is available, the app saves it to the Library.
- Open the partial result in **Library** and select **Resume** when that button is available. The app reuses valid checkpoints from the original job.
- Review any flagged audio intervals before using the transcript. TXT, Markdown, and JSON exports preserve the partial status and the list of affected intervals.
- Use **Save Recording** to keep the original audio separately. Recovery of orphaned recording fragments after an unexpected exit is currently limited to diagnostics.

### Recording calls with headphones

In **Запись**, select the microphone and system audio option. The app remembers your choice. When someone else speaks, check the **System** percentage. It measures the computer output separately from the mixed recording. The recording includes other apps and notification sounds too.

On macOS, allow microphone and screen/system audio recording when prompted. Restart the app after changing permissions. See [system audio capture](docs/features/system-audio-capture.md) for troubleshooting.

### Yab meeting detection

Enable **Напоминания о встречах в Yab** under **Запись**. Install the `yab` command from Yab Settings → Developers and enable agent access. No extension is needed. While Whisper Wrapper is open, it checks the active tab every ten seconds. A Google Meet, Zoom or Teams meeting URL can trigger the prompt even in the lobby. Background tabs and desktop meeting clients do not trigger it.

When a new meeting is detected, a small reminder appears above other windows on the display with your pointer. It leaves keyboard focus in your current app. Choose **Записать** to open Whisper Wrapper and record your microphone and all system audio, or **Пропустить** to dismiss it. The reminder closes when you start recording manually, leave the meeting tab or turn detection off. If the popup fails to load, the app tries a desktop notification.

Returning to the same meeting restores the in-app banner without repeating the popup within 30 minutes. You can also click **Record mic + system audio** in that banner.

While recording a detected meeting, Whisper Wrapper tracks its original Yab tab even when you switch tabs. Closing it prompts you at the next check. If the tab stays open, another local check prompts after 60 seconds without sustained speech in the recorded audio. Brief sounds such as a cough usually do not restart the timer. The detector looks for at least 1.25 seconds of voice activity with gaps under half a second. Music or sustained noise can affect it. Pausing resets the timer.

Choose **Остановить** to finish the recording or **Продолжить** to start a fresh minute. Recording continues while the prompt is open. If conversation resumes, the silence prompt disappears. This works independently of ongoing transcription.

### Codex in the Library

Sign in with `codex login` and check `codex login status`. Choose a call in **Library**. Both actions send the stored transcript to Codex on demand.

The Library remembers the summary model and knowledge model separately on this device. It lists models from `codex debug models`. The default is `gpt-6.2-sol`. A saved selection takes priority over `meetingNotes.codexModel` and the default. If the catalog is unavailable, the app keeps your selection and shows a warning.

Expand **Промпт для саммари** or **Промпт для базы** to see the application prompt including the transcript before sending. Select a domain first for the knowledge preview. Previewing reads local data and does not submit a model request. The prompt templates live in [callLibrary.js](src/services/callLibrary.js).

- **Название и саммари · Codex** generates a short title based on the conversation and a summary in the transcript language in one request. Tags stay unchanged. After you rename a call with the pencil button, **Саммари · Codex** updates only its summary. Older entries lack a manual rename marker, so save their titles with the pencil button before summarizing if you want to keep them.
- **Загрузка в базу** lists active domains in `~/workspace/knowledge`. Choose one, optionally give a meeting date, participants and series, then click **Сохранить через Codex**. Resume incomplete calls first.

The upload uses your local `knowledge-call` skill and `bin/kb` CLI. Codex reads relevant domain context and drafts an English meeting entry. Codex selects up to eight numbered passages in the same request. The app copies the selected text directly from the transcript and records each passage’s original character range. It saves these excerpts as a source alongside a new or existing meeting reference. If the selection is empty, invalid or covers the entire transcript, nothing is written. The app uses `kb plan` and `kb apply` for the write, then runs indexing and lint. If indexing fails after the save, the Library shows a warning and the saved path. Run `bin/kb index --embed` from the vault to retry indexing.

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
