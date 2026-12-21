const { whisper } = require('../config/default');

const gigaam = require('./gigaamService');

const modelNames = new Set([gigaam.model, ...whisper.availableModels.map(model => model.name)]);
const integerIn = (minimum, maximum) => value => Number.isInteger(value) && value >= minimum && value <= maximum;
const isBoolean = value => typeof value === 'boolean';
const validators = {
    model: (value, installed) => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,79}$/i.test(value) &&
        (modelNames.has(value) || installed()?.some(model => model.name === value)),
    language: value => typeof value === 'string' && /^(?:auto|[a-z]{2,3})$/.test(value),
    threads: integerIn(1, 64),
    translate: isBoolean,
    useInitialPrompt: isBoolean,
    initialPrompt: value => typeof value === 'string' && value.length <= 1000 && !value.includes('\0'),
    useGpu: isBoolean,
    flashAttn: isBoolean,
    gpuDevice: integerIn(0, 16)
};

function transcriptionSettings(defaults, overrides = {}, installed = () => []) {
    if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
        throw new Error('Invalid transcription settings');
    }
    const settings = { useInitialPrompt: true, useGpu: true, flashAttn: true, gpuDevice: 0, threads: 4, translate: false };
    for (const [key, validate] of Object.entries(validators)) {
        if (validate(defaults[key], installed)) settings[key] = defaults[key];
    }
    for (const [key, value] of Object.entries(overrides)) {
        if (!Object.prototype.hasOwnProperty.call(validators, key) || !validators[key](value, installed)) {
            throw new Error(`Invalid transcription option: ${key}`);
        }
        settings[key] = value;
    }
    if (settings.model === gigaam.model) return { model: gigaam.model, language: 'auto' };
    return settings;
}

module.exports = { transcriptionSettings, isStandardModel: model => modelNames.has(model) };
