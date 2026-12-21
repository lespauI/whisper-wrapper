function readWhisperProgress(report) {
    let pending = '';
    return data => {
        const lines = (pending + data.toString()).split(/[\r\n]/);
        pending = lines.pop().slice(-96);
        for (const line of lines) {
            const match = /whisper_print_progress_callback:\s*progress\s*=\s*(\d{1,3})%\s*$/.exec(line);
            if (match && Number(match[1]) <= 100) report(Number(match[1]));
        }
    };
}

function progressRange(report, start, end, duration) {
    if (!report) return undefined;
    return (percentage, stage, detail) => report((100 * start + percentage * (end - start)) / duration, stage, detail);
}

module.exports = { readWhisperProgress, progressRange };
