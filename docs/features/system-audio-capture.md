# System Audio Capture (Loopback Recording)

Capture audio playing through your computer's speakers — meetings, video calls, browser audio — alongside or instead of microphone input.

## Recording a call

1. Open **Record Audio** and select **Microphone + System audio**. Choose **System audio only** to omit your microphone.
2. Start the recording and grant the requested permissions.
3. In mixed mode, check the **System** level during remote speech. A moving main level alone can indicate that only your microphone is audible.
4. Stop recording and use **Save Recording** to keep the audio.

Headphones can stay connected. All application audio, including music and notifications, is part of the recording. The app requests the display stream on a user gesture, immediately stops and removes the video track, and passes audio alone to the recorder. If the system track is missing or already ended, recording fails visibly. If it disconnects during recording, the app stops and assembles the recorded portion.

## macOS troubleshooting

Allow the recording app to access **Microphone** and **Screen & System Audio Recording** under **System Settings → Privacy & Security**. Restart the app after changing access. On macOS 14.2 and later Electron uses CoreAudio taps. When running from an IDE or terminal, check the parent app's capture permissions and usage description. See the [Electron desktop capture documentation](https://www.electronjs.org/docs/latest/api/desktop-capturer#caveats).

## Audio mixing

The Web Audio mixer applies a gain of 0.7 to each input. A compressor feeds a single audio stream to the recorder. The separate system level is measured before mixing. The app leaves local playback enabled.

## VAD Compatibility

Voice Activity Detection works correctly in all three capture modes. The VAD pipeline operates on the final mixed stream, so silence detection, gating, and offline segmentation all function as expected regardless of which audio source is active.

## Implementation

- `src/main/callHandlers.js` checks the requesting frame and user gesture before granting loopback capture.
- `src/renderer/controllers/RecordingController.js` manages source selection, the audio mix and track cleanup.
- `src/main/ipcHandlers.js` persists `recording.captureMode` in the JSON configuration. Allowed values are `microphone` (default), `system` and `both`.
