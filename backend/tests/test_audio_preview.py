import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient


def _make_song(path: Path, seconds: float = 3):
    """前 1 秒靜音、1–2 秒 880Hz、之後靜音：用來驗證峰值的位置"""
    subprocess.run(
        ['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i',
         f"aevalsrc='0.5*sin(2*PI*880*t)*between(t,1,2)':s=44100:d={seconds}", '-c:a', 'flac', str(path)],
        check=True, capture_output=True,
    )


@unittest.skipUnless(shutil.which('ffmpeg'), 'Preview tests require ffmpeg')
class AudioPreviewTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.root = base / 'Music'
        self.root.mkdir()
        self.cache = base / 'cache'
        self.song = self.root / 'song.flac'
        _make_song(self.song)

        env = patch.dict(os.environ, {'SQLITE_DB_PATH': str(base / 'test.db'), 'PREVIEW_CACHE_DIR': str(self.cache)})
        env.start()
        self.addCleanup(env.stop)
        from app.router import audio
        from app.services import audio_preview
        self.preview = audio_preview
        app = FastAPI()
        app.include_router(audio.router)
        self.client = TestClient(app)
        root = patch.object(audio, 'MUSIC_ROOT', self.root)
        root.start()
        self.addCleanup(root.stop)

    def create(self, path=None):
        return self.client.post('/audios/preview', json={'path': str(path or self.song)})

    def test_returns_peaks_on_the_original_timeline(self):
        data = self.create().json()
        self.assertEqual(data['peaks_per_second'], 100)
        self.assertAlmostEqual(data['duration'], 3, delta=0.05)
        peaks = data['peaks']
        self.assertEqual(max(peaks), 1)
        self.assertLess(max(peaks[10:90]), 0.01)   # 0.1–0.9 秒靜音
        self.assertGreater(min(peaks[110:190]), 0.9)  # 1.1–1.9 秒有聲音
        self.assertLess(max(peaks[210:290]), 0.01)

    def test_audio_is_constant_bitrate_mp3_with_the_same_length(self):
        data = self.create().json()
        mp3 = self.cache / f"{data['key']}.mp3"
        probe = json.loads(subprocess.run(
            ['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_name,bit_rate:format=duration', '-of', 'json', str(mp3)],
            check=True, capture_output=True,
        ).stdout)
        self.assertEqual(probe['streams'][0]['codec_name'], 'mp3')
        self.assertEqual(probe['streams'][0]['bit_rate'], '128000')
        self.assertAlmostEqual(float(probe['format']['duration']), 3, delta=0.06)

        response = self.client.get(data['audio_url'].removeprefix('/api'), headers={'Range': 'bytes=0-99'})
        self.assertEqual(response.status_code, 206)
        self.assertEqual(response.headers['content-type'], 'audio/mpeg')
        self.assertEqual(len(response.content), 100)

    def test_second_request_uses_the_cache(self):
        first = self.create().json()
        with patch.object(self.preview.subprocess, 'run', side_effect=AssertionError('should not transcode')):
            second = self.create().json()
        self.assertEqual(first, second)

    def test_changed_source_gets_a_new_preview(self):
        first = self.create().json()['key']
        _make_song(self.song, seconds=4)
        second = self.create().json()
        self.assertNotEqual(first, second['key'])
        self.assertAlmostEqual(second['duration'], 4, delta=0.05)

    def test_evicts_least_recently_used_previews_over_the_limit(self):
        other = self.root / 'other.flac'
        _make_song(other)
        first = self.create().json()['key']
        size = sum(f.stat().st_size for f in self.cache.iterdir())
        os.utime(self.cache / f'{first}.mp3', (1, 1))
        os.utime(self.cache / f'{first}.json', (1, 1))
        with patch.dict(os.environ, {'PREVIEW_CACHE_MAX_BYTES': str(size + size // 2)}):
            second = self.create(other).json()['key']
        names = {f.name for f in self.cache.iterdir()}
        self.assertEqual(names, {f'{second}.mp3', f'{second}.json'})

    def test_rejects_paths_outside_music_root_and_non_audio(self):
        outside = Path(self.temp.name) / 'secret.flac'
        shutil.copy(self.song, outside)
        self.assertEqual(self.create(outside).status_code, 400)
        self.assertEqual(self.create(self.root / '..' / 'secret.flac').status_code, 400)
        text = self.root / 'notes.txt'
        text.write_text('hi')
        self.assertEqual(self.create(text).status_code, 400)
        self.assertEqual(self.create(self.root / 'missing.flac').status_code, 404)

    def test_unknown_preview_is_404(self):
        self.assertEqual(self.client.get(f"/audios/preview/{'0' * 40}.mp3").status_code, 404)
        self.assertEqual(self.client.get('/audios/preview/not-a-key.mp3').status_code, 404)


if __name__ == '__main__':
    unittest.main()
