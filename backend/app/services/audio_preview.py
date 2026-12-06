"""歌詞工作區用的預覽：把原檔轉成小的 MP3，並算出音波峰值。

- MP3 用固定位元率（CBR）：VBR 在部分瀏覽器跳轉不準，對時工具不能接受。
- 時間軸和原檔一致（不裁切），歌詞時間碼可以直接沿用。
- 依「路徑＋修改時間＋大小」快取；總量超過上限時刪掉最久沒用的。
"""
import array
import hashlib
import json
import os
import re
import subprocess
import threading
from typing import Dict, List, Optional

PEAKS_PER_SECOND = 100
_PCM_RATE = 8000
_WINDOW = _PCM_RATE // PEAKS_PER_SECOND
KEY_PATTERN = re.compile(r'^[0-9a-f]{40}$')

_locks: Dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


def cache_dir() -> str:
    return os.environ.get('PREVIEW_CACHE_DIR', '/app/data/preview-cache')


def cache_limit_bytes() -> int:
    return int(os.environ.get('PREVIEW_CACHE_MAX_BYTES', str(2 * 1024 ** 3)))


def preview_key(path: str) -> str:
    stat = os.stat(path)
    return hashlib.sha1(f'{path}\0{stat.st_mtime_ns}\0{stat.st_size}'.encode()).hexdigest()


def audio_path(key: str) -> str:
    return os.path.join(cache_dir(), f'{key}.mp3')


def _peaks_path(key: str) -> str:
    return os.path.join(cache_dir(), f'{key}.json')


def _lock_for(key: str) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault(key, threading.Lock())


def _compute_peaks(source: str) -> List[float]:
    """解成 8kHz 單聲道 PCM，每 10ms 取最大振幅，正規化到 0–1。"""
    result = subprocess.run(
        ['ffmpeg', '-v', 'error', '-i', source, '-vn', '-ac', '1', '-ar', str(_PCM_RATE), '-f', 's16le', '-'],
        capture_output=True, check=True, timeout=300,
    )
    samples = array.array('h', result.stdout[: len(result.stdout) // 2 * 2])
    peaks = [
        max(max(chunk), -min(chunk)) if (chunk := samples[i:i + _WINDOW]) else 0
        for i in range(0, len(samples), _WINDOW)
    ]
    top = max(peaks, default=0) or 1
    return [round(p / top, 3) for p in peaks]


def _evict(keep: str) -> None:
    folder = cache_dir()
    entries = []
    for name in os.listdir(folder):
        full = os.path.join(folder, name)
        if os.path.isfile(full):
            stat = os.stat(full)
            entries.append((stat.st_mtime, stat.st_size, full))
    total = sum(size for _, size, _ in entries)
    for _, size, full in sorted(entries):
        if total <= cache_limit_bytes():
            break
        if os.path.basename(full).startswith(keep):
            continue
        os.remove(full)
        total -= size


def ensure_preview(source: str) -> dict:
    """回傳 {key, duration, peaks_per_second, peaks}；沒有快取時先產生（阻塞，需在執行緒池呼叫）。"""
    key = preview_key(source)
    mp3, peaks_file = audio_path(key), _peaks_path(key)
    with _lock_for(key):
        if not (os.path.exists(mp3) and os.path.exists(peaks_file)):
            os.makedirs(cache_dir(), exist_ok=True)
            tmp = f'{mp3}.tmp'
            subprocess.run(
                ['ffmpeg', '-v', 'error', '-y', '-i', source, '-vn', '-map', '0:a:0', '-map_metadata', '-1',
                 '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '128k', '-f', 'mp3', tmp],
                capture_output=True, check=True, timeout=600,
            )
            peaks = _compute_peaks(source)
            with open(f'{peaks_file}.tmp', 'w') as f:
                json.dump(peaks, f)
            os.replace(tmp, mp3)
            os.replace(f'{peaks_file}.tmp', peaks_file)
            _evict(keep=key)
        # 更新使用時間，清理時才知道哪些最久沒用
        for file in (mp3, peaks_file):
            os.utime(file)
        with open(peaks_file) as f:
            peaks = json.load(f)
    return {
        'key': key,
        'duration': len(peaks) / PEAKS_PER_SECOND,
        'peaks_per_second': PEAKS_PER_SECOND,
        'peaks': peaks,
    }


def cached_audio(key: str) -> Optional[str]:
    if not KEY_PATTERN.match(key):
        return None
    path = audio_path(key)
    return path if os.path.isfile(path) else None
