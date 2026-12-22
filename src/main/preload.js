const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
contextBridge.exposeInMainWorld('electronAPI', {
    // File operations
    selectFile: () => ipcRenderer.invoke('dialog:openFile'),
    authorizeDroppedFile: file => ipcRenderer.invoke('dialog:authorizeDroppedFile', webUtils.getPathForFile(file)),
    saveFile: (content, filename) => ipcRenderer.invoke('dialog:saveFile', content, filename),
  
    studio: {
        recording: (active, paused) => ipcRenderer.invoke('studio:recording', active, paused),
        ready: kind => ipcRenderer.invoke('studio:ready', kind),
        onControl: callback => {
            const listener = (_, action) => callback(action);
            ipcRenderer.on('studio:control', listener);
            return () => ipcRenderer.removeListener('studio:control', listener);
        }
    },
    calls: {
        watch: enabled => ipcRenderer.invoke('calls:watch', enabled),
        recording: active => ipcRenderer.invoke('calls:recording', active),
        reminder: reason => ipcRenderer.invoke('calls:reminder', reason),
        onStatus: callback => {
            const listener = (_, state) => callback(state);
            ipcRenderer.on('calls:status', listener);
            return () => ipcRenderer.removeListener('calls:status', listener);
        },
        domains: () => ipcRenderer.invoke('calls:domains'),
        models: () => ipcRenderer.invoke('calls:models'),
        studioSettings: id => ipcRenderer.invoke('calls:studio-settings', id),
        cancel: (id, kind) => ipcRenderer.invoke('calls:cancel', id, kind),
        onProofreadProgress: callback => {
            const listener = (_, progress) => callback(progress);
            ipcRenderer.on('calls:proofread-progress', listener);
            return () => ipcRenderer.removeListener('calls:proofread-progress', listener);
        },
        proofread: (id, options) => ipcRenderer.invoke('calls:proofread', id, options),
        studioRun: (id, options) => ipcRenderer.invoke('calls:studio-run', id, options),
        ask: options => ipcRenderer.invoke('calls:ask', options),
        preview: (id, action, domain, context) => ipcRenderer.invoke('calls:preview', id, action, domain, context),
        summarize: (id, model) => ipcRenderer.invoke('calls:summarize', id, model),
        save: (id, domain, context, model) => ipcRenderer.invoke('calls:save', id, domain, context, model)
    },

    // Audio recording
    startRecording: (options) => ipcRenderer.invoke('recording:start', options),
    stopRecording: (audioData) => ipcRenderer.invoke('recording:stop', audioData),
    pauseRecording: () => ipcRenderer.invoke('recording:pause'),
    resumeRecording: () => ipcRenderer.invoke('recording:resume'),
    getRecordingStatus: () => ipcRenderer.invoke('recording:status'),
    getRecordingSettings: () => ipcRenderer.invoke('recording:settings'),
    updateRecordingSettings: (settings) => ipcRenderer.invoke('recording:updateSettings', settings),
    getRecordingHistory: () => ipcRenderer.invoke('recording:history'),
    getRecordingConstraints: () => ipcRenderer.invoke('recording:constraints'),
    getAudioSources: () => ipcRenderer.invoke('recording:getAudioSources'),
  
    // Transcription
    cancelTranscription: () => ipcRenderer.invoke('transcription:cancel'),
    transcribeFile: (filePath, options) => ipcRenderer.invoke('transcription:file', filePath, options),
    transcribeAudio: (audioData, prompt = null, options = {}) => ipcRenderer.invoke('transcription:audio', audioData, prompt, options),
    resumeTranscription: (historyId) => ipcRenderer.invoke('transcription:resume', historyId),
  
    // Configuration
    getConfig: () => ipcRenderer.invoke('config:get'),
    setConfig: (config) => ipcRenderer.invoke('config:set', config),
  
    // File system
    getAppPath: () => ipcRenderer.invoke('app:getPath'),
    getAppPaths: () => ipcRenderer.invoke('app:getPaths'),
    openProjectDirectory: () => ipcRenderer.invoke('app:openProjectDirectory'),

    // Recording auto-save
    saveRecordingChunk: (audioData, filename) => ipcRenderer.invoke('recording:saveChunk', audioData, filename),
    loadRecordingChunk: (filePath) => ipcRenderer.invoke('recording:loadChunk', filePath),
    deleteRecordingChunk: (filePath) => ipcRenderer.invoke('recording:deleteChunk', filePath),
    findRecordingChunks: (sessionId) => ipcRenderer.invoke('recording:findChunks', sessionId),
    startRecordingChunkSession: () => ipcRenderer.invoke('recording:startChunkSession'),
    // VAD metrics (QA/devtools)
    getVADMetrics: () => ipcRenderer.invoke('recording:vadMetrics:get'),
    updateVADMetrics: (metrics) => ipcRenderer.invoke('recording:vadMetrics:set', metrics),
  
    // Local Whisper
    testWhisper: () => ipcRenderer.invoke('whisper:test'),
    detectGpuBackend: () => ipcRenderer.invoke('whisper:detectGpuBackend'),

    // Model management
    downloadModel: (modelName) => ipcRenderer.invoke('model:download', modelName),
    getModelInfo: (modelName) => ipcRenderer.invoke('model:info', modelName),
    
    // AI Refinement - Templates
    getAllTemplates: () => ipcRenderer.invoke('template:getAll'),
    getTemplate: (id) => ipcRenderer.invoke('template:get', id),
    getDefaultTemplate: () => ipcRenderer.invoke('template:getDefault'),
    createTemplate: (templateData) => ipcRenderer.invoke('template:create', templateData),
    updateTemplate: (id, templateData) => ipcRenderer.invoke('template:update', id, templateData),
    deleteTemplate: (id) => ipcRenderer.invoke('template:delete', id),
    setDefaultTemplate: (id) => ipcRenderer.invoke('template:setDefault', id),
    
    // AI Refinement - Ollama
    testOllamaConnection: () => ipcRenderer.invoke('ollama:testConnection'),
    getOllamaModels: () => ipcRenderer.invoke('ollama:getModels'),
    refineText: (text, templateId) => ipcRenderer.invoke('ollama:refineText', text, templateId),
    abortRefinement: (requestId) => ipcRenderer.invoke('ollama:abortRequest', requestId),
    abortAllRefinements: () => ipcRenderer.invoke('ollama:abortAllRequests'),
    getActiveRefinements: () => ipcRenderer.invoke('ollama:getActiveRequests'),
    
    // AI Refinement - Settings
    getAIRefinementSettings: () => ipcRenderer.invoke('aiRefinement:getSettings'),
    saveAIRefinementSettings: (settings) => ipcRenderer.invoke('aiRefinement:saveSettings', settings),
    debugAIRefinementSettings: () => ipcRenderer.invoke('aiRefinement:debugSettings'),
  
    // Event listeners
    onTranscriptionProgress: (callback) => {
        ipcRenderer.on('transcription:progress', callback);
        return () => ipcRenderer.removeListener('transcription:progress', callback);
    },
    onRecordingUpdate: (callback) => {
        ipcRenderer.on('recording:update', callback);
    },
    onModelDownloadProgress: (callback) => {
        ipcRenderer.on('model:download:progress', callback);
    },
    onRefinementProgress: (callback) => {
        ipcRenderer.on('refinement:progress', callback);
    },
    onRefinementStream: (callback) => {
        ipcRenderer.on('refinement:stream', callback);
    },
  
    // Remove listeners
    removeAllListeners: (channel) => {
        ipcRenderer.removeAllListeners(channel);
    },

    // Transcription library
    transcriptions: {
        store: (text, metadata) => ipcRenderer.invoke('transcriptions:store', { text, metadata }),
        list: (filters) => ipcRenderer.invoke('transcriptions:list', filters || {}),
        get: (id) => ipcRenderer.invoke('transcriptions:get', { id }),
        update: (id, changes) => ipcRenderer.invoke('transcriptions:update', { id, changes }),
        delete: (id) => ipcRenderer.invoke('transcriptions:delete', { id }),
        reindex: () => ipcRenderer.invoke('transcriptions:reindex'),
        regenerateMeta: (id) => ipcRenderer.invoke('transcriptions:regenerateMeta', { id }),
        previewFile: (filePath, options) => ipcRenderer.invoke('transcriptions:previewFile', { ...options, filePath }),
        reprocess: (id, options) => ipcRenderer.invoke('transcriptions:reprocess', { ...options, id }),
        saveVersion: (id, text, baseVersionId) => ipcRenderer.invoke('transcriptions:saveVersion', { id, text, baseVersionId }),
        selectVersion: (id, versionId) => ipcRenderer.invoke('transcriptions:selectVersion', { id, versionId })
    },

    // Meeting notes
    meetingNotes: {
        getConfig: () => ipcRenderer.invoke('meetingNotes:getConfig'),
        saveConfig: (settings) => ipcRenderer.invoke('meetingNotes:saveConfig', { settings }),
        generate: (transcriptionId, options) => ipcRenderer.invoke('meetingNotes:generate', { transcriptionId, options }),
        get: (transcriptionId) => ipcRenderer.invoke('meetingNotes:get', { transcriptionId }),
        delete: (transcriptionId) => ipcRenderer.invoke('meetingNotes:delete', { transcriptionId }),
        hasNotes: (transcriptionId) => ipcRenderer.invoke('meetingNotes:hasNotes', { transcriptionId }),
        getTemplates: () => ipcRenderer.invoke('meetingNotes:getTemplates'),
        createTemplate: (template) => ipcRenderer.invoke('meetingNotes:createTemplate', { template }),
        updateTemplate: (id, changes) => ipcRenderer.invoke('meetingNotes:updateTemplate', { id, changes }),
        deleteTemplate: (id) => ipcRenderer.invoke('meetingNotes:deleteTemplate', { id })
    },

    // Audio playback
    readAudioFile: (filePath) => ipcRenderer.invoke('audio:readFile', filePath)
});

// Expose a limited API for the renderer
contextBridge.exposeInMainWorld('versions', {
    node: () => process.versions.node,
    chrome: () => process.versions.chrome,
    electron: () => process.versions.electron,
    app: () => require('../../package.json').version
});
