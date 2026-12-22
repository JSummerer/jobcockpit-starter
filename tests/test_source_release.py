"""Exercise source packaging without opening a working database or Git history."""
from pathlib import Path
import re
import tempfile
import unittest
from urllib.parse import unquote, urlsplit

import cockpit
from tools import source_release as release


class DistributionTests(unittest.TestCase):
    def test_browser_fixtures_and_server_use_the_same_shell(self):
        page = (cockpit.ROOT / 'static/index.html').read_text(encoding='utf-8')
        declarations = re.findall(r'(?:src|href)="(/[a-z0-9_-]+\.(?:css|js))"', page)
        self.assertCountEqual(['/', *declarations], cockpit.STATIC_FILES.keys())
        for route in declarations:
            self.assertEqual(cockpit.STATIC_FILES[route][0], 'static' + route)

    def test_every_distribution_includes_the_same_runtime(self):
        # The exporter and Docker each have an independently reviewed allowlist.
        expected = cockpit.RUNTIME_FILES
        self.assertCountEqual(expected, release.RUNTIME_FILES)
        recipe = (cockpit.ROOT / 'Dockerfile').read_text(encoding='utf-8').replace('\\\n', ' ')
        copied = [name for line in recipe.splitlines() if line.startswith('COPY ') for name in line.split()[1:-1]]
        self.assertCountEqual(expected, copied)
        # As process 1 the server ignores SIGTERM, so Docker would kill it.
        # test_deployment checks that it ends cleanly on SIGINT.
        self.assertIn('STOPSIGNAL SIGINT', recipe.splitlines())
        rules = (cockpit.ROOT / '.dockerignore').read_text(encoding='utf-8').splitlines()
        self.assertEqual({line for line in rules if line and not line.startswith('#')},
                         {'**', '!Dockerfile', '!.dockerignore', '!static/', 'static/**',
                          *('!'+name for name in expected)})
        self.assertLess(rules.index('!static/'), rules.index('static/**'))
        for name in expected:
            if name.startswith('static/'):
                self.assertLess(rules.index('static/**'), rules.index('!' + name))

    def test_starter_keeps_its_local_address_and_data_volume(self):
        config = (cockpit.ROOT / 'compose.yaml').read_text(encoding='utf-8')
        self.assertIn('name: jobcockpit-starter\n', config)
        self.assertIn('/data/${JOBCOCKPIT_DB:-cockpit.sqlite3}', config)
        self.assertIn('data:/data', config)
        port = '${JOBCOCKPIT_PORT:-18766}'
        self.assertIn(f'"127.0.0.1:{port}:{port}"', config)
        self.assertIn('read_only: true', config)
        self.assertIn('no-new-privileges:true', config)
        self.assertIn('USER 10001:10001', (cockpit.ROOT / 'Dockerfile').read_text())

    def test_the_review_copy_has_the_documented_inputs_and_local_links(self):
        files = set(release.FILES)
        self.assertTrue({'AGENTS.md', 'CLAUDE.md', 'README.md'} <= files)
        self.assertEqual((cockpit.ROOT / '.gitignore').read_bytes(), release.distribution_ignores())
        for name in files:
            data = release.read_source(cockpit.ROOT, name).decode('utf-8')
            if name.endswith(('.cjs', '.js')):
                for dependency in re.findall(r"""\brequire\(\s*['"](\.[^'"]*)['"]\s*\)""", data):
                    with self.subTest(script=name, dependency=dependency):
                        target = ((cockpit.ROOT / name).parent / dependency).resolve()
                        self.assertIn(target.relative_to(cockpit.ROOT).as_posix(), files)
            if not name.endswith('.md'):
                continue
            links = re.findall(r'\]\(([^ )]+)\)', data)
            if name == 'CLAUDE.md':
                imports = re.findall(r'^@([\w./-]+)$', data, re.M)
                self.assertIn('AGENTS.md', imports)
                links.extend(imports)
            for link in links:
                url = urlsplit(link)
                if url.scheme:
                    continue
                with self.subTest(page=name, link=link):
                    page = cockpit.ROOT / name
                    target = (page.parent / unquote(url.path)).resolve() if url.path else page
                    self.assertIn(target.relative_to(cockpit.ROOT).as_posix(), files)
                    if url.fragment:
                        headings = re.findall(r'^#+ (.+)$', target.read_text(encoding='utf-8'), re.M)
                        anchors = [re.sub(r'[^\w -]', '', heading.lower()).replace(' ', '-') for heading in headings]
                        self.assertIn(unquote(url.fragment), anchors)


class SourceReleaseTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name)
        self.root = self.folder / 'source'
        self.destination = self.folder / 'review copy'
        for name in release.FILES:
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(f'Synthetic • {name}\r\n'.encode())

    def test_only_named_files_are_copied_and_ignores_are_scoped_to_the_copy(self):
        self.assertEqual(len(release.FILES), len(set(release.FILES)))
        for name in ('.git/config', '.env', 'data/demo.sqlite3', 'static/private.csv',
                     'static/new-module.js', 'tests/log.txt', 'docs/notes.md', 'backup.zip',
                     'jobs.sqlite3.review-list.json', 'jobs.sqlite3.recommendations.json',
                     'local-evidence/check.txt', 'tools/.env', 'tests/private.sqlite3-wal'):
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b'private sentinel')
        release.export_source(self.root, self.destination)
        actual = {p.relative_to(self.destination).as_posix(): p.read_bytes()
                  for p in self.destination.rglob('*') if p.is_file()}
        expected = {name: (self.root / name).read_bytes() for name in release.FILES}
        rules = actual['.gitignore'].decode().splitlines()
        self.assertEqual({rule[2:] for rule in rules if rule.startswith('!/') and not rule.endswith('/')},
                         set(release.FILES))
        self.assertIn('/*', rules)
        for folder in ('static', 'tests', 'tools', 'docs'):
            self.assertLess(rules.index(f'!/{folder}/'), rules.index(f'/{folder}/*'))
        self.assertNotIn('Synthetic', actual['.gitignore'].decode())
        expected['.gitignore'] = release.distribution_ignores()
        self.assertEqual(actual, expected)
        again = self.folder / 'second copy'
        release.export_source(self.destination, again)
        for name, data in actual.items():
            self.assertEqual((again / name).read_bytes(), data)

    def test_existing_destination_is_untouched(self):
        self.destination.mkdir()
        existing = self.destination / 'README.md'
        existing.write_bytes(b'keep me')
        with self.assertRaises(FileExistsError):
            release.export_source(self.root, self.destination)
        self.assertEqual(list(self.destination.iterdir()), [existing])
        self.assertEqual(existing.read_bytes(), b'keep me')

    def test_paths_must_stay_inside_the_project(self):
        private = self.folder / 'private.txt'
        private.write_bytes(b'private sentinel')
        for name in ('../private.txt', str(private)):
            with self.assertRaises(ValueError):
                release.read_source(self.root, name)

    def test_bad_input_leaves_no_directory(self):
        last = self.root / release.FILES[-1]
        last.unlink()
        with self.assertRaises(FileNotFoundError):
            release.export_source(self.root, self.destination)
        self.assertFalse(self.destination.exists())
        last.write_bytes(b'SQLite format 3\0')
        with self.assertRaises(ValueError):
            release.export_source(self.root, self.destination)
        self.assertFalse(self.destination.exists())

    def test_hardlinked_source_is_not_copied(self):
        private = self.folder / 'note.txt'
        private.hardlink_to(self.root / 'README.md')
        with self.assertRaisesRegex(ValueError, 'Verknüpfungen'):
            release.export_source(self.root, self.destination)
        self.assertFalse(self.destination.exists())

    def test_linked_source_file_or_folder_is_rejected(self):
        for name in ('cockpit.py', 'static'):
            with self.subTest(name=name):
                original = self.root / name
                moved = original.rename(self.folder / name)
                original.symlink_to(moved, target_is_directory=moved.is_dir())
                with self.assertRaisesRegex(ValueError, 'Symbolischer Link'):
                    release.export_source(self.root, self.destination)
                self.assertFalse(self.destination.exists())
                original.unlink()
                moved.rename(original)
