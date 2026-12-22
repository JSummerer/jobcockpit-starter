"""Eine lokale Quellkopie zur Prüfung vor der Weitergabe erstellen."""
import argparse
import os
from pathlib import Path
import stat
import sys


# Review each addition. Git tracking and Docker inclusion do not grant permission
# to share a file. Keep every path literal, including the two fictional examples.
RUNTIME_FILES = (
    'cockpit.py', 'job_catalog.py', 'job_fields.py', 'proposal.example.json',
    'static/index.html', 'static/proposal.example.csv',
    'static/app.js', 'static/collection.js', 'static/finder.js',
    'static/english.js', 'static/language.js', 'static/workspace.js',
    'static/personal.js', 'static/writing.js', 'static/capture.js', 'static/planning.js', 'static/applications.js', 'static/research.js',
    'static/dashboard.css', 'static/detail.css', 'static/style.css', 'static/tools.css',
)

PROJECT_FILES = (
    '.gitignore', '.dockerignore', 'Dockerfile', 'compose.yaml',
    'README.md', 'DOCKER.md', 'PROJECT_CONSTITUTION.md', 'AGENTS.md', 'CLAUDE.md', 'AGENT_QUICKSTART.md',
    'docs/development.md', 'docs/research-tools.md', 'docs/sharing.md',
    'docs/handbuch.de.md', 'docs/datenformate.de.md',
    'tools/research_mcp.py', 'tools/source_release.py',
)

TEST_FILES = (
    'tests/test_activity.py', 'tests/test_calendar.py', 'tests/test_catalog.py',
    'tests/test_cockpit.py', 'tests/test_csv_guard.py',
    'tests/test_deployment.py', 'tests/test_http.py', 'tests/test_input_boundaries.py',
    'tests/test_intake.py', 'tests/test_recovery.py', 'tests/recovery_restore_port.py',
    'tests/test_research_mcp.py', 'tests/test_source_release.py', 'tests/test_workflow_recovery.py',
    'tests/collection_demo.py', 'tests/product_fixture.py', 'tests/sample_jobs.py', 'tests/test_sample_jobs.py',
    'tests/collection_place.cjs', 'tests/personal_rules.cjs', 'tests/capture_rules.cjs', 'tests/planning.cjs',
    'tests/research_rules.cjs', 'tests/ui_dependencies.cjs', 'tests/catalog_selection_dom.cjs',
    'tests/date_fields_dom.cjs', 'tests/editing_dom.cjs', 'tests/personal_workspace_dom.cjs',
    'tests/browser_zoom.cjs', 'tests/product_browser.cjs', 'tests/applications_browser.cjs', 'tests/handoff_browser.cjs',
    'tests/editing_browser.cjs', 'tests/writing_browser.cjs', 'tests/workspace_state_dom.cjs',
    'tests/language_dom.cjs', 'tests/diagnostics_dom.cjs', 'tests/international_browser.cjs', 'tests/table_browser.cjs',
)

FILES = RUNTIME_FILES + PROJECT_FILES + TEST_FILES


def distribution_ignores():
    """Keep the new tree source-only without listing private project files."""
    rules = ['# Nur die in tools/source_release.py geprüften Dateien aufnehmen.', '/*']
    directories = {Path(name).parent for name in FILES}
    for folder in sorted(directories, key=lambda path: (len(path.parts), path)):
        if folder.parts:
            rules.extend([f'!/{folder.as_posix()}/', f'/{folder.as_posix()}/*'])
        rules.extend(f'!/{name}' for name in sorted(FILES) if Path(name).parent == folder)
    return ('\n'.join(rules) + '\n').encode('utf-8')


def read_source(root, name):
    """Reject links, including links in place of source directories."""
    relative = Path(name)
    if relative.anchor or '..' in relative.parts:
        raise ValueError(f'Pfad liegt außerhalb des Projekts. Betroffene Datei · {name}')
    path = root
    for part in relative.parts:
        path /= part
        if path.is_symlink():
            raise ValueError(f'Symbolischer Link im Quellpfad · {name}')
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError(f'Nur reguläre Dateien ohne weitere Verknüpfungen zulässig · {name}')
    # Check the opened file too. Do not copy a different file substituted
    # between reviewing the path and reading its contents.
    flags = getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0)
    with open(path, 'rb', opener=lambda filename, mode: os.open(filename, mode | flags)) as source:
        opened = os.fstat(source.fileno())
        if not os.path.samestat(info, opened) or opened.st_nlink != 1 or not stat.S_ISREG(opened.st_mode):
            raise ValueError(f'Quelldatei wurde beim Öffnen ausgewechselt · {name}')
        data = source.read()
    if b'\0' in data:
        raise ValueError(f'Unerwartete Binärdatei · {name}')
    data.decode('utf-8')
    return data


def export_source(root, destination):
    # Read the small source set first. A missing input leaves no partial kit.
    if root.is_symlink():
        raise ValueError('Der Quellordner ist ein symbolischer Link.')
    contents = {name: read_source(root, name) for name in FILES}
    contents['.gitignore'] = distribution_ignores()
    destination.mkdir(mode=0o700)
    for name, data in contents.items():
        target = destination / name
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open('xb') as output:
            output.write(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', type=Path, metavar='ZIEL', help='Neuer Ordner in einem bestehenden privaten Verzeichnis')
    args = parser.parse_args()
    try:
        export_source(Path(__file__).absolute().parents[1], args.destination)
    except (OSError, ValueError) as error:
        parser.exit(1, f'Kopie unvollständig. Zielordner nicht weitergeben. {error}\n')
    print(f'{len(FILES)} Dateien nach {args.destination} kopiert. Prüfe vor der Weitergabe alle Inhalte.')


if __name__ == '__main__':
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(encoding='utf-8', errors='backslashreplace')
    main()
