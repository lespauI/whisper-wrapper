const stages = {
    prepare: 'Подготовка аудио',
    detect: 'Определение языка',
    decode: 'Расшифровка',
    retry: 'Повторная проверка фрагмента',
    cached: 'Загрузка готовых фрагментов',
    save: 'Сохранение в библиотеку'
};

function clock(seconds) {
    const minutes = Math.floor(seconds / 60);
    return minutes + ':' + String(seconds % 60).padStart(2, '0');
}

export class UploadProgress {
    constructor(root, filePath, status) {
        this.status = status;
        this.started = Date.now();
        this.bar = root.querySelector('.progress-bar');
        this.fill = root.querySelector('.progress-fill');
        this.elapsed = root.querySelector('.progress-elapsed');
        this.remaining = root.querySelector('.progress-remaining');
        this.label = root.querySelector('.progress-text');
        this.percent = root.querySelector('.progress-percent');
        root.querySelector('.progress-file').textContent = filePath.split(/[\\/]/).pop();
        this.update({ stage: 'prepare', percentage: 0 });
        this.timer = setInterval(() => this.tick(), 1000);
    }

    update({ stage, percentage, detail }) {
        if (!Object.hasOwn(stages, stage) || !Number.isFinite(percentage)) return;
        const now = Date.now();
        const value = Math.min(99, Math.max(this.value || 0, percentage));
        if (stage === 'cached' || stage === 'retry') {
            this.baseline = null;
            this.firstSample = null;
            this.finish = null;
        } else if (stage === 'decode') {
            this.baseline ??= { time: now, value: this.value || 0 };
            if (value > this.baseline.value && value > (this.value || 0)) {
                const sample = this.firstSample || this.baseline;
                const rate = (now - sample.time) / (value - sample.value);
                this.finish = now + rate * (100 - value);
                this.firstSample ??= { time: now, value };
            }
        }
        this.value = value;
        this.stage = stage;
        const percent = Math.floor(value);
        const label = stages[stage] + (detail ? ' · ' + detail : '');
        this.label.textContent = label;
        this.percent.textContent = value > 0 ? percent + '%' : '';
        this.fill.style.width = value + '%';
        this.bar.classList.toggle('indeterminate', !value);
        if (value) this.bar.setAttribute('aria-valuenow', String(percent));
        else this.bar.removeAttribute('aria-valuenow');
        this.tick(true);
    }

    tick(force = false) {
        const now = Date.now();
        this.elapsed.textContent = 'Прошло ' + clock(Math.floor((now - this.started) / 1000));
        if (this.stage !== 'decode' && this.stage !== 'detect') {
            this.remaining.textContent = '';
        } else if (this.finish > now) {
            this.remaining.textContent = 'Осталось ≈ ' + clock(Math.ceil((this.finish - now) / 1000));
        } else {
            this.remaining.textContent = this.finish ? 'Уточняем время…' : 'Оцениваем время…';
        }
        const message = [this.label.textContent, this.percent.textContent, this.remaining.textContent].filter(Boolean).join(' · ');
        if (force || (message !== this.lastMessage && document.getElementById('status-text')?.textContent === this.lastMessage)) {
            this.status.updateStatus(message);
            this.lastMessage = message;
        }
    }

    stop() {
        clearInterval(this.timer);
    }
}
