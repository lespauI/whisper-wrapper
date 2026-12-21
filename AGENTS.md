# Whisper Wrapper

## Project

Whisper Wrapper is an Electron app for recording microphone and system audio,
transcribing files and calls locally with whisper.cpp, and editing, summarizing
and exporting transcripts. Some optional features use external AI services.

Use a Node.js version compatible with the locked Electron release. Check
`package-lock.json` for engine requirements and `package.json` for scripts.
Run `npm start` for development.

## Architecture

- `src/main/` manages windows and IPC. Trace channels through `ipcHandlers.js`,
  `callHandlers.js`, `refinementHandlers.js` and the relevant bridge in
  `preload.js` or `meeting-reminder-preload.js`.
- `src/renderer/` contains the HTML/CSS interface, app state in `app/` and
  UI logic in `controllers/`. Start with `RecordingController.js` for mixed audio.
- `src/services/` contains the following workflows.
  - `recordingService.js` and `yabMeetings.js` handle recording and meeting detection.
  - `transcriptionService.js` coordinates local Whisper. Check `localWhisperService.js`
    for inference and `resumableTranscription.js` for checkpoints and recovery.
  - `transcriptionStoreService.js` persists the library. `callLibrary.js` handles
    Codex summaries and writes to the knowledge base.
  - `meetingNotesService.js`, `codexService.js` and `ollamaService.js` handle
    meeting notes and model integrations.
- `src/config.js` loads and saves `data/config.json`. Check `src/config/default.js`
  for static defaults and model definitions.

## Development

- Work within the request and preserve unrelated changes. For complex tasks,
  share a short plan and proceed regardless of how many files are involved.
- Keep edits focused. Update related tests and user-facing documentation when
  behavior changes. Follow any more specific instructions in nested `AGENTS.md` files.
- Use JavaScript in `src/`, CommonJS in main and services, and ES modules in
  renderer controllers. Match nearby filenames and follow ESLint and Prettier.
- Explain non-obvious constraints in comments when useful. Propagate errors
  or report them with enough context to diagnose the failure.
- Report results in chat. Remove temporary review and fix reports you created
  unless the user asked to keep them.

## Permissions

- Ask when an ambiguity materially affects the result or the work would expand
  beyond the request. Honor approval already given for the task.
- Get approval before changing dependencies, build or CI configuration, running
  full builds or packaging, or making substantial architectural changes.
- Get approval before expanding renderer privileges, changing security boundaries
  or performing destructive actions. Routine IPC fixes and file moves within
  the requested scope can proceed when they preserve access and user data.
- Commit or push only on explicit request. Never force-push.

## Safety and privacy

- Validate IPC senders, arguments and file access in the main process. Expose
  only the required operations through preload. Use argument arrays with
  `execFile` or `spawn` and keep user input out of shell commands.
- Preserve original recordings and transcripts during AI processing. Maintain
  compatibility with saved settings, library entries and partial checkpoints.
- When proofreading, allow recognition fixes supported by context, such as
  «тимс» to «Teams». Check that wording changes preserve meaning and facts.
- Treat transcripts and model output as untrusted data. Keep previews local.
  Require a user action for sending content to external models or writing to
  the knowledge base. Account for latency and cost when adding model calls.
- Keep credentials, recordings and private transcripts out of Git and logs.
  Use synthetic fixtures and isolated temporary storage for tests.

## Testing

- Add unit tests for new behavior and regression tests for fixes. Run relevant
  local checks without asking. Get approval before using real user data, paid
  services or live external writes in tests.
- After a coherent set of code edits, run `npm run lint` and `npm run test:unit`.
  The lint script can miss nested files. Run `npx --no-install eslint` with
  explicit paths for changed source files the script skips.
- Run `npm run test:integration` for affected workflows. Some tests need local
  models, audio fixtures or Ollama. Check prerequisites before running them.
- `npm test` runs all Jest projects. `npm run test:e2e` selects only the Jest
  E2E tests in `tests/e2e/*.test.js`. Coverage thresholds in `jest.config.js`
  apply globally when running `npm run test:coverage`.
- For browser UI tests, run
  `npx --no-install playwright test --config tests/e2e/playwright.config.ts`.
  Playwright discovers TypeScript specs in `tests/e2e/tests/` separately from Jest.
- For documentation-only edits, verify paths and commands and run `git diff --check`.
  Report what passed, what failed and any checks skipped with the reason.
