const { execFile } = require('child_process');
const os = require('os');
const path = require('path');

const providers = {
    'Google Meet': [/^https:\/\/meet\.google\.com$/, /^\/(?:[a-z]{3}-[a-z]{4}-[a-z]{3}|lookup\/[\w-]+)(?:[/?#]|$)/],
    Zoom: [/^https:\/\/(?:[\w-]+\.)*zoom\.(?:us|com)$/, /^\/(?:j\/\d+|my\/[\w.-]+|wc\/(?:join\/)?\d+)(?:[/?#]|$)/],
    Teams: [/^https:\/\/teams\.(?:microsoft\.com|live\.com|cloud\.microsoft)$/, /^\/(?:v2\/)?(?:#\/)?(?:l\/meetup-join\/|meet\/|meeting\/|join\/|_#\/meetup-join\/|dl\/launcher\/launcher\.html\?[^#]*meetup-join)/]
};

function checkYab(tabId = null) {
    const patterns = Object.entries(providers).map(([name, [host, route]]) => [name, host.source, route.source]);
    const script = `
        const context = native_context({ section: 'tabs', limit: 200 });
        const tracked = ${JSON.stringify(tabId)};
        if (tracked) {
            let closed = false;
            if (context.activeTab?.id !== tracked && !context.tabs.some(tab => tab.id === tracked)) {
                const open = tabs();
                const present = id => open.some(tab => tab.id && id?.toLowerCase().startsWith(tab.id.toLowerCase()));
                const empty = !context.activeTab && context.hasMoreTabs === false && !context.tabs.length && !open.length;
                closed = empty || (present(context.activeTab?.id) && !present(tracked));
            }
            return JSON.stringify({ provider: null, id: '', closed });
        }
        const none = JSON.stringify({ provider: null, id: '' });
        const active = context.activeTab;
        let url = active?.url || '';
        const origin = url.match(/^https:\\/\\/[^/?#]+/i)?.[0];
        const match = ${JSON.stringify(patterns)}.find(([, host]) => new RegExp(host, 'i').test(origin));
        if (!match) return none;
        const route = new RegExp(match[2], 'i');
        if (!route.test(url.slice(origin.length))) {
            const id = String(active.id).toLowerCase();
            const tab = tabs().find(item => item.id && id.startsWith(item.id.toLowerCase()));
            const address = tab?.line?.match(/(?:^|,\\s+)(https:\\/\\/\\S+)\\s*$/i)?.[1];
            if (!address || !address.toLowerCase().startsWith(origin.toLowerCase() + '/')) return none;
            url = address;
            if (!route.test(url.slice(origin.length))) return none;
        }
        const room = url.replace(/.*launcher\\.html\\?[^#]*?meetup-join/i, 'meetup-join')
            .replace(/\\?.*$/, '').replace(/#(?!\\/|$).*$/, '').replace(/\\/$/, '');
        let id = 0;
        for (let i = 0; i < room.length; i++) id = (Math.imul(id, 31) + room.charCodeAt(i)) | 0;
        return JSON.stringify({ provider: match[0], id: String(id), tabId: context.activeTab.id });
    `;
    const env = { ...process.env, PATH: [process.env.PATH, path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin'].join(path.delimiter) };
    return new Promise((resolve, reject) => {
        execFile('yab', ['exec', script, '--timeout', '5', '--json'], { timeout: 7000, env }, (error, stdout) => {
            if (error) return reject(new Error(error.code === 'ENOENT' ? 'Install the yab CLI in Yab Settings → Developers.' : 'Open Yab and enable agent access to detect meetings.'));
            try {
                const output = JSON.parse(stdout);
                const result = JSON.parse(output.content[0].text.split('\n')[0]);
                if (output.isError || ![null, ...Object.keys(providers)].includes(result.provider)) throw new Error();
                resolve(result);
            } catch {
                reject(new Error('Cannot read the active tab from Yab.'));
            }
        });
    });
}

class MeetingWatcher {
    constructor(emit) {
        this.emit = emit;
        this.seen = new Map();
    }

    stop() {
        clearTimeout(this.timer);
        this.run = null;
        this.seen.clear();
        this.active = undefined;
        this.current = null;
        this.tracked = null;
        this.recording = false;
    }

    setRecording(recording) {
        this.recording = recording;
        if (!recording) {
            if (this.tracked) {
                this.active = this.tracked.key;
                this.seen.set(this.active, Date.now());
            }
            this.tracked = null;
            this.current = null;
        } else if (this.current && !this.tracked) {
            this.tracked = this.current;
            this.emit({ monitoring: true });
        }
    }

    update(result) {
        if (this.tracked) {
            if (result.closed && !this.tracked.closed) {
                this.tracked.closed = true;
                this.emit({ closed: true });
            }
            return;
        }
        const { provider, id, tabId } = result;
        const now = Date.now();
        for (const [key, time] of this.seen) {
            if (now - time > 30 * 60000) this.seen.delete(key);
        }
        const key = provider ? provider + id : null;
        this.current = provider ? { provider, tabId, key } : null;
        const notify = provider && !this.seen.has(key);
        if (provider) this.seen.set(key, now);
        if (this.recording && provider) this.setRecording(true);
        else if (key !== this.active) this.emit(provider ? { provider, notify } : { active: false });
        this.active = key;
    }

    start() {
        this.stop();
        const poll = async () => {
            try {
                const tracked = this.tracked;
                if (!tracked?.closed) {
                    const result = await checkYab(tracked?.tabId);
                    if (this.run !== poll) return;
                    if (tracked === this.tracked) this.update(result);
                }
            } catch (error) {
                if (this.run !== poll) return;
                if (!this.tracked) this.active = undefined;
                this.current = null;
                this.emit({ error: error.message });
            }
            if (this.run === poll) this.timer = setTimeout(poll, 10000);
        };
        this.run = poll;
        poll();
    }
}

module.exports = { checkYab, MeetingWatcher };
