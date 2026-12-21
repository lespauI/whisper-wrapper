#!/bin/bash
# Optional user-local installation. No changes to Whisper models or preferences.
set -euo pipefail
umask 077
if [[ "$(uname -sm)" != "Darwin arm64" || ! -x /usr/bin/sandbox-exec ]]; then
    echo "GigaAM MLX needs Apple Silicon and macOS sandbox-exec." >&2
    exit 1
fi
command -v ffmpeg >/dev/null
command -v python3.12 >/dev/null

root="$HOME/Library/Application Support/Whisper Wrapper/gigaam-v4-mlx"
runtime=3cc96995b7e5d8b5e427933f35b089670567eef6
asr=https://huggingface.co/aystream/GigaAM-v4-e2e-rnnt-mlx/resolve/d9bf6960e5987a19fc4d4b60544b61c509f4b6e4
vad=https://huggingface.co/aystream/GigaAM-VAD-mlx/resolve/f3f4028a4f6ab24526f58bb4e5659ce06a75ec39
mkdir -p "$root/asr" "$root/vad"
cd "$root"
python3.12 -m venv venv
venv/bin/python -m pip install --timeout 120 "mlx==0.33.0" "git+https://github.com/aystream/gigaam-mlx.git@$runtime"

fetch() {
    local file="$1" url="$2" hash="$3"
    if [[ -f "$file" && "$(shasum -a 256 "$file" | cut -d' ' -f1)" == "$hash" ]]; then
        return
    fi
    curl -fL --retry 4 "$url/${file#*/}" -o "$file.part"
    printf '%s  %s\n' "$hash" "$file.part" | shasum -a 256 -c -
    mv "$file.part" "$file"
}
fetch asr/config.json "$asr" 7070b6538080b56b63d5f94f482b6d7eab9457dd557ac3af81d34af36a799ee5
fetch asr/tokenizer.model "$asr" f547bcb38e071694ef1ddb25d9d40c86b4ab88cd0b16ab9fd52f27dd52c48e39
fetch asr/weights.safetensors "$asr" bd05e44e75ee645e60675b9b74d9aee02a484914f07bede9cdcbf79466277351
fetch vad/config.json "$vad" d500194e96f0d3793ba3a24a23898352134c5ff9fa151475ab8258f28db7bf99
fetch vad/weights.safetensors "$vad" fdbec4b3f7a3861ccb0f22d080e7c4a5ca04cd19c38d718c02aa76cdaead3f32

/usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' "$root/venv/bin/python" -I -c '
from gigaam_mlx import load_model, load_vad_model
load_model("rnnt", repo_id="asr")
load_vad_model(repo_id="vad")
'
printf '%s\n' "$runtime" > ready
echo "GigaAM v4 installed. Open Профили → Модель to use it."
