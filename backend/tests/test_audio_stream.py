import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient


class AudioStreamTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / 'Music'
        self.root.mkdir()
        self.song = self.root / 'song.flac'
        self.song.write_bytes(b'0123456789')

        with patch.dict(os.environ, {'SQLITE_DB_PATH': str(Path(self.temp.name) / 'test.db')}):
            from app.router import audio
        app = FastAPI()
        app.include_router(audio.router)
        self.client = TestClient(app)
        patcher = patch.object(audio, 'MUSIC_ROOT', self.root)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_streams_whole_file(self):
        response = self.client.get('/audios/stream', params={'path': str(self.song)})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, b'0123456789')
        self.assertEqual(response.headers['content-type'], 'audio/flac')

    def test_content_type_does_not_depend_on_system_mimetypes(self):
        song = self.root / 'song.M4A'
        song.write_bytes(b'x')
        with patch('mimetypes.guess_type', return_value=(None, None)):
            response = self.client.get('/audios/stream', params={'path': str(song)})
        self.assertEqual(response.headers['content-type'], 'audio/mp4')

    def test_honours_range_requests_for_seeking(self):
        response = self.client.get('/audios/stream', params={'path': str(self.song)}, headers={'Range': 'bytes=2-4'})
        self.assertEqual(response.status_code, 206)
        self.assertEqual(response.content, b'234')

    def test_rejects_paths_outside_music_root(self):
        outside = Path(self.temp.name) / 'secret.flac'
        outside.write_bytes(b'x')
        for path in (outside, self.root / '..' / 'secret.flac'):
            response = self.client.get('/audios/stream', params={'path': str(path)})
            self.assertEqual(response.status_code, 400)

    def test_rejects_non_audio_files(self):
        text = self.root / 'notes.txt'
        text.write_text('hi')
        self.assertEqual(self.client.get('/audios/stream', params={'path': str(text)}).status_code, 400)

    def test_missing_file_is_404(self):
        response = self.client.get('/audios/stream', params={'path': str(self.root / 'nope.flac')})
        self.assertEqual(response.status_code, 404)


if __name__ == '__main__':
    unittest.main()
