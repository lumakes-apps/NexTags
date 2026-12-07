import concurrent.futures
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from app.dependencies import navidrome_hook as hook


class RefreshRequestTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.request = Path(directory.name) / 'requests' / 'request.json'
        self.status = Path(directory.name) / 'status.json'
        for key, value in [('REQUEST_FILE', str(self.request)), ('STATUS_FILE', str(self.status))]:
            patcher = patch.object(hook, key, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def save(self, folder):
        hook.request_navidrome_refresh('tags_saved', {'file_path': folder + '/song.flac'})
        return json.loads(self.request.read_text())

    def test_accumulates_folders_across_libraries_and_deduplicates(self):
        self.save('/Music/B 人聲/artist/a')
        self.save('/Music/B 人聲/artist/a')
        result = self.save('/Music/A 純音樂/artist/b')
        self.assertEqual(result['folders'], ['/Music/A 純音樂/artist/b', '/Music/B 人聲/artist/a'])
        self.assertFalse(result['scan_all'])

    def test_successful_acknowledgment_releases_only_completed_batch(self):
        first = self.save('/Music/B 人聲/a')
        self.save('/Music/B 人聲/b')  # 掃描期間抵達的新請求
        self.status.write_text(json.dumps({'ok': True, 'request_requested_at': first['requested_at']}))
        self.assertEqual(len(self.save('/Music/B 人聲/c')['folders']), 3)
        latest = json.loads(self.request.read_text())
        self.status.write_text(json.dumps({'ok': True, 'request_requested_at': latest['requested_at']}))
        self.assertEqual(self.save('/Music/B 人聲/d')['folders'], ['/Music/B 人聲/d'])

    def test_failed_scan_keeps_pending_folders(self):
        first = self.save('/Music/B 人聲/a')
        self.status.write_text(json.dumps({'ok': False, 'request_requested_at': first['requested_at']}))
        self.assertEqual(len(self.save('/Music/B 人聲/b')['folders']), 2)

    def test_legacy_or_global_requests_are_not_lost(self):
        hook.request_navidrome_refresh('pending_move', {'source': '/Music/B 人聲/a/song.flac'})
        self.assertTrue(self.save('/Music/B 人聲/b')['scan_all'])

    def test_concurrent_saves_keep_every_folder(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as executor:
            list(executor.map(self.save, [f'/Music/B 人聲/album{i}' for i in range(24)]))
        self.assertEqual(len(json.loads(self.request.read_text())['folders']), 24)

    def test_invalid_path_does_not_replace_valid_request(self):
        before = self.save('/Music/B 人聲/a')
        for path in ['/etc/song.flac', '/Music/../etc/song.flac', '']:
            with self.subTest(path=path):
                hook.request_navidrome_refresh('tags_saved', {'file_path': path})
                self.assertEqual(json.loads(self.request.read_text()), before)


class TargetMappingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        script = Path(__file__).resolve().parents[2] / 'deploy/navidrome-refresh-hook/scan_targets.py'
        spec = importlib.util.spec_from_file_location('scan_targets', script)
        cls.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.module)

    def test_uses_database_ids_and_preserves_spaces_and_unicode(self):
        request = {'scan_all': False, 'folders': ['/Music/B 人聲/易言/彩虹節拍', '/Music/A 純音樂/Artist/Album']}
        self.assertEqual(self.module.scan_targets(request, [(23, 'B 人聲'), (41, 'A 純音樂')]),
                         ['23:易言/彩虹節拍', '41:Artist/Album'])

    def test_unknown_or_unsafe_folder_fails_without_broadening_scope(self):
        for folder in ['/Music/Other/album', '/Music/B 人聲/../Other', '/Music/B 人聲/line\nbreak']:
            with self.subTest(folder=folder), self.assertRaises(ValueError):
                self.module.scan_targets({'scan_all': False, 'folders': [folder]}, [(1, 'B 人聲')])

    def test_existing_global_events_keep_legacy_behavior(self):
        self.assertEqual(self.module.scan_targets({'reason': 'playlist_generate_m3u'}, []), [])


if __name__ == '__main__':
    unittest.main()
