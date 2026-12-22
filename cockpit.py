#!/usr/bin/env python3
"""Lokale Stellenverwaltung für eine Person. Benötigt nur die Python-Standardbibliothek."""

import argparse
import base64
import binascii
import csv
import hashlib
import hmac
import io
import json
import math
import os
import re
import secrets
import selectors
import shlex
import sqlite3
import stat
import sys
import tempfile
import time
from contextlib import closing
from datetime import date, datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer as BaseHTTPServer
from pathlib import Path
from unicodedata import normalize
from urllib.parse import parse_qs, urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from job_catalog import catalog_metadata
from job_fields import (
    CORRECTION_FIELDS, CSV_RESEARCH, DEADLINE, FIELDS, INTAKE_CSV_REQUIRED, INTAKE_CSV_RESEARCH,
    MANUAL_FIELDS, MANUAL_OPTIONAL_RESEARCH, PERSONAL, RESEARCH, SHAREABLE_RESEARCH,
    correction_provenance, manual_records, personal_selection,
    proposal_effective_patch, proposal_patch, selection_changes,
    shareable_research, strings, update_options, valid_calendar_day, valid_id, valid_proposal_source_url,
    valid_url, validate_deadline_patch, validate_personal_record, validate_research_record,
)

ROOT = Path(__file__).resolve().parent
BACKEND_FILES = ('cockpit.py', 'job_catalog.py', 'job_fields.py')
STATIC_FILES = {
    '/': ('static/index.html', 'text/html; charset=utf-8'),
    '/english.js': ('static/english.js', 'text/javascript; charset=utf-8'),
    '/language.js': ('static/language.js', 'text/javascript; charset=utf-8'),
    '/workspace.js': ('static/workspace.js', 'text/javascript; charset=utf-8'),
    '/app.js': ('static/app.js', 'text/javascript; charset=utf-8'),
    '/collection.js': ('static/collection.js', 'text/javascript; charset=utf-8'),
    '/personal.js': ('static/personal.js', 'text/javascript; charset=utf-8'),
    '/writing.js': ('static/writing.js', 'text/javascript; charset=utf-8'),
    '/capture.js': ('static/capture.js', 'text/javascript; charset=utf-8'),
    '/research.js': ('static/research.js', 'text/javascript; charset=utf-8'),
    '/planning.js': ('static/planning.js', 'text/javascript; charset=utf-8'),
    '/applications.js': ('static/applications.js', 'text/javascript; charset=utf-8'),
    '/finder.js': ('static/finder.js', 'text/javascript; charset=utf-8'),
    '/style.css': ('static/style.css', 'text/css; charset=utf-8'),
    '/dashboard.css': ('static/dashboard.css', 'text/css; charset=utf-8'),
    '/detail.css': ('static/detail.css', 'text/css; charset=utf-8'),
    '/tools.css': ('static/tools.css', 'text/css; charset=utf-8'),
}
EXAMPLE_FILES = {
    '/proposal.example.json': ('proposal.example.json', 'application/json; charset=utf-8'),
    '/proposal.example.csv': ('static/proposal.example.csv', 'text/csv; charset=utf-8'),
}
RUNTIME_FILES = (*BACKEND_FILES, *(name for name, _ in (STATIC_FILES | EXAMPLE_FILES).values()))

DEFAULT_DB = ROOT / 'data' / 'cockpit.sqlite3'
DEFAULT_TIMEZONE = 'Europe/Berlin'
MAX_BYTES = 20 * 1024 * 1024
MAX_RESTORE_BYTES = 10 * 1024 * 1024
MAX_INTAKE_BYTES = 1024 * 1024
MAX_REVIEW_LIST_BYTES = 64 * 1024
MAX_REVIEW_LIST_LABEL_LENGTH = 160
MAX_PROPOSALS = 100
MAX_SAFE_INTEGER = 2**53 - 1  # Browser receipts compare IDs and versions exactly.
ACTIVITY_LIMIT = 8
PERSONAL_EDIT_FIELDS = (*PERSONAL, 'cover_letter_draft', 'favorite', 'declined')
INTAKE_PREVIEW_KEY = secrets.token_bytes(32)

# working_schema compares these statements with SQLite's stored SQL verbatim.
SCHEMA_V1 = {
 'jobs': 'CREATE TABLE jobs (id TEXT PRIMARY KEY, research TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL)',
 'personal': 'CREATE TABLE personal (job_id TEXT PRIMARY KEY REFERENCES jobs(id), payload TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL)',
 'imports': 'CREATE TABLE imports (id INTEGER PRIMARY KEY, imported_at TEXT NOT NULL, source_name TEXT NOT NULL, sha256 TEXT NOT NULL, row_count INTEGER NOT NULL, added INTEGER NOT NULL, updated INTEGER NOT NULL)',
 'proposals': "CREATE TABLE proposals (id INTEGER PRIMARY KEY, job_id TEXT NOT NULL, base_version INTEGER NOT NULL, patch TEXT NOT NULL, sources TEXT NOT NULL, rationale TEXT NOT NULL, created_at TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', resolved_at TEXT)",
 'audit': 'CREATE TABLE audit (id INTEGER PRIMARY KEY, occurred_at TEXT NOT NULL, action TEXT NOT NULL, job_id TEXT, detail TEXT NOT NULL)',
}

SCHEMA = {**SCHEMA_V1, 'snippets': 'CREATE TABLE snippets (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL)'}


def application_build(root):
    """Short fingerprint of the shipped program files, independent of installation path."""
    build = hashlib.sha256()
    for name in sorted(RUNTIME_FILES):
        with (root / name).open('rb') as source:
            content_hash = hashlib.file_digest(source, 'sha256').digest()
        build.update(name.encode('ascii') + b'\0' + content_hash)
    return build.hexdigest()[:16]


def now():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def calendar_timezone():
    return os.environ.get('JOBCOCKPIT_TIMEZONE', DEFAULT_TIMEZONE)


def calendar_zone():
    """One explicit calendar for the local server, CLI and research checks."""
    name = calendar_timezone()
    if name == 'UTC':
        return timezone.utc  # Also works on systems without an IANA database.
    invalid = 'Ungültige JOBCOCKPIT_TIMEZONE. Bitte einen IANA-Namen wie Europe/Berlin oder UTC angeben.'
    if (not re.fullmatch(r'[A-Za-z0-9_+-]+(?:/[A-Za-z0-9_+-]+)*', name)
            or name in ('localtime', 'posixrules', 'Factory') or name.startswith(('posix/', 'right/'))):
        raise ValueError(invalid)
    try:
        return ZoneInfo(name)
    except ZoneInfoNotFoundError:
        try:
            ZoneInfo('UTC')
        except ZoneInfoNotFoundError:
            raise ValueError('Zeitzonendaten fehlen. Bitte System-Zeitzonendaten oder das Python-Paket tzdata installieren oder JOBCOCKPIT_TIMEZONE=UTC wählen.') from None
        raise ValueError('Zeitzone unbekannt oder nicht installiert. Bitte JOBCOCKPIT_TIMEZONE prüfen.') from None
    except (ValueError, OSError):
        raise ValueError(invalid) from None


def calendar_now():
    try:
        local = datetime.fromisoformat(now()).astimezone(calendar_zone())
    except OverflowError:
        raise ValueError('Kalendertag außerhalb des unterstützten Zeitraums') from None
    if local.year < 1000:
        raise ValueError('Kalendertag benötigt ein Jahr zwischen 1000 und 9999')
    return local


def calendar_today():
    return calendar_now().date()


def calendar_state():
    return {'calendar_today': calendar_today().isoformat(), 'calendar_timezone': calendar_timezone()}


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def browser_integer(value, minimum=1):
    """Check a number before publishing a receipt or committing its write."""
    if type(value) is not int or not minimum <= value <= MAX_SAFE_INTEGER:
        raise ValueError('Ganzzahl außerhalb des sicheren Bereichs für den Browser')
    return value


def working_schema(db):
    """Recognize only a new database or an exact supported schema."""
    version = db.execute('PRAGMA user_version').fetchone()[0]
    actual = dict(db.execute("SELECT name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'"))
    if actual != {0: {}, 1: SCHEMA_V1, 2: SCHEMA}.get(version):
        raise ValueError('Unbekannte Datenbankversion oder unerwartetes Schema; keine Änderung')
    return version


def connect(path=DEFAULT_DB, *, mode='auto'):
    path = Path(path)
    if mode not in ('auto', 'new', 'existing'):
        raise ValueError('Unbekannter Startmodus')
    if mode != 'existing':
        path.parent.mkdir(parents=True, exist_ok=True)
    if mode == 'new':
        # Reserve the name exclusively, even if a different process starts concurrently.
        path.touch(mode=0o600, exist_ok=False)
    if mode == 'auto':
        db = sqlite3.connect(path)
    else:
        # mode=rw will not create a replacement if the chosen file went missing.
        db = sqlite3.connect(path.absolute().as_uri()+'?mode=rw', uri=True)
    try:
        version = working_schema(db)  # Do not change permissions on an unrelated file.
        if mode == 'existing' and version == 0:
            raise ValueError('Leere Datei. Eine bestehende Job-Cockpit-Datenbank auswählen.')
        os.chmod(path, 0o600)
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys=ON')
    except Exception:
        db.close()
        raise
    return db


def init(db):
    version = working_schema(db)
    if version == 2:
        return
    if version == 1:
        # Backup before opening a write transaction. Failure aborts migration.
        path = Path(db.execute('PRAGMA database_list').fetchone()[2])
        if not path.is_file():
            raise ValueError('Migration benötigt einen dateibasierten Bestand')
        directory = path.resolve().parent / 'backups'
        directory.mkdir(mode=0o700,exist_ok=True)
        backup(db,directory/('before-schema2-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S')+'-'+secrets.token_hex(6)+'.sqlite3'))
        with db:
            db.execute('BEGIN IMMEDIATE')
            db.execute(SCHEMA['snippets'])
            db.execute('PRAGMA user_version=2')
        return
    with db:
        db.execute('BEGIN IMMEDIATE')
        for statement in SCHEMA.values():
            db.execute(statement)
        db.execute('PRAGMA user_version=2')


def log(db, action, job_id=None, detail=''):
    at = now()
    cursor = db.execute('INSERT INTO audit(occurred_at,action,job_id,detail) VALUES (?,?,?,?)',
                        (at, action, job_id, detail))
    return {'at': at, 'seq': browser_integer(cursor.lastrowid), 'action': action}


# Legacy inventory migration writes directly to the catalog. Research CSV uses read_intake_csv.
def parse_csv(data):
    if len(data) > MAX_BYTES:
        raise ValueError('CSV ist größer als 20 MB')
    reader = csv.DictReader(io.StringIO(data.decode('utf-8-sig'), newline=''), strict=True)
    if reader.fieldnames != list(FIELDS):
        raise ValueError('CSV-Schema stimmt nicht: erwartet werden die 26 dokumentierten Felder in gleicher Reihenfolge')
    result, seen = [], set()
    for row in reader:
        if None in row or any(v is None for v in row.values()):
            raise ValueError('CSV-Zeile hat falsche Spaltenzahl')
        # Existing viewer protects CSV formula-like strings with an apostrophe.
        row = {k: v[1:] if len(v) > 1 and v[0] == "'" and v[1] in '=+-@\t\r' else v for k, v in row.items()}
        valid_id(row['id'])
        if row['id'] in seen:
            raise ValueError('Doppelte ID: ' + row['id'])
        if not row['employer'].strip() or not row['title'].strip():
            raise ValueError('Arbeitgeber und Titel sind Pflichtfelder')
        strings({k:v for k,v in row.items() if k != 'id'}, FIELDS)
        seen.add(row['id'])
        result.append(row)
    if not result:
        raise ValueError('Leere CSV wird nicht importiert')
    return result


def stored_fields(research_json, personal_json):
    """An incomplete join is a read error, never a new or missing listing."""
    if personal_json is None:
        raise ValueError('Unvollständige Stelle im Arbeitsbestand. Persönliche Angaben fehlen.')
    research, personal = strict_json(research_json), strict_json(personal_json)
    validate_research_record(research)
    validate_personal_record(personal)
    return research, personal


class CSVImportConflict(ValueError):
    def __init__(self, preview):
        super().__init__('CSV-Konflikte: Vorschau prüfen und explizit entscheiden; nichts importiert')
        self.preview = preview


def csv_import_preview(db, data, rows=None, *, target_path=None):
    """Read-only plan. The token binds approval to input bytes and target research."""
    rows = parse_csv(data) if rows is None else rows
    ignored_personal_rows = 0
    conflicts, new_ids, unchanged_ids, snapshot = [], [], [], []
    for row in rows:
        rid = row['id']
        # A one-row import need not load every private draft into memory.
        # A missing personal record must never make an existing ID look new.
        old = None if db is None else db.execute(
            'SELECT j.research, j.version, p.payload FROM jobs j '
            'LEFT JOIN personal p ON p.job_id=j.id WHERE j.id=?', (rid,)).fetchone()
        # Personal text is never proposed, exposed or bound into the research
        # snapshot. Count differences so a personal-only edit is not mistaken for an import.
        snapshot.append([rid, old[:2] if old else None])
        if old is None:
            new_ids.append(rid)
            continue
        research, personal = stored_fields(old[0], old[2])
        if any(personal.get(key, '') != row[key] for key in PERSONAL):
            ignored_personal_rows += 1
        changes = {k: {'current': research.get(k, ''), 'incoming': row[k]}
                   for k in CSV_RESEARCH if research.get(k, '') != row[k]}
        if changes:
            conflicts.append({'id': rid, 'research_version': old[1], 'changes': changes})
        else:
            unchanged_ids.append(rid)
    target = (str(Path(target_path).resolve()) if target_path is not None else
              ('' if db is None else db.execute('PRAGMA database_list').fetchone()[2]))
    token = hashlib.sha256(dump([target, hashlib.sha256(data).hexdigest(), snapshot]).encode()).hexdigest()
    return {'kind': 'csv_import_preview', 'read_only': True, 'preview_token': token,
            'rows': len(rows), 'new_ids': new_ids, 'unchanged_ids': unchanged_ids,
            'ignored_personal_rows': ignored_personal_rows,
            'conflicts': conflicts, 'personal_existing': 'preserved', 'deadline_existing': 'preserved'}


def csv_import_counts(preview, *, accept_preview, keep_existing):
    """Apply the same decision to the CLI preflight and the locked preview."""
    if accept_preview is not None and accept_preview != preview['preview_token']:
        raise CSVImportConflict(preview)  # Reject stale approval even if a conflict disappeared.
    conflicts = len(preview['conflicts'])
    if conflicts and not (accept_preview or keep_existing):
        raise CSVImportConflict(preview)
    counts = {
        'rows': preview['rows'],
        'added': len(preview['new_ids']),
        'updated': 0 if keep_existing else conflicts,
        'unchanged': len(preview['unchanged_ids']),
    }
    if keep_existing and conflicts:
        counts['skipped'] = conflicts
    return counts


def backup_before_import(dbfile):
    """A separate reader sees the committed state while the importer holds the write lock."""
    if not dbfile:
        raise ValueError('Rechercheändernder CSV-Import benötigt eine dateibasierte Datenbank für die Vorsicherung')
    directory = Path(dbfile).parent / 'backups'
    directory.mkdir(mode=0o700, exist_ok=True)
    os.chmod(directory, 0o700)
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S')
    target = directory / f'before-import-{stamp}-{secrets.token_hex(4)}.sqlite3'
    # Calling backup on the writing connection can deadlock.
    with closing(sqlite3.connect(Path(dbfile).resolve().as_uri() + '?mode=ro', uri=True)) as source:
        backup(source, target)
    return target.name


def import_csv(db, data, source_name='CSV', *, accept_preview=None, keep_existing=False):
    """Recheck the file and target in one transaction before applying a legacy inventory."""
    rows = parse_csv(data)
    if accept_preview is not None and keep_existing:
        raise ValueError('Entweder Vorschau übernehmen oder vorhandene Recherche behalten')
    if db.in_transaction:
        raise ValueError('CSV-Import benötigt eine eigene Transaktion')

    with db:
        db.execute('BEGIN IMMEDIATE')
        version = working_schema(db)
        dbfile = db.execute('PRAGMA database_list').fetchone()[2]
        preview = csv_import_preview(db if version else None, data, rows, target_path=dbfile or None)
        counts = csv_import_counts(preview, accept_preview=accept_preview, keep_existing=keep_existing)
        if not (counts['added'] or counts['updated']):
            return counts  # No migration, audit entry or backup.

        existing = version and db.execute('SELECT 1 FROM jobs LIMIT 1').fetchone()
        backup_name = backup_before_import(dbfile) if existing or version == 1 else None
        if version == 0:
            for statement in SCHEMA.values():
                db.execute(statement)
            db.execute('PRAGMA user_version=2')
        elif version == 1:
            db.execute(SCHEMA['snippets'])
            db.execute('PRAGMA user_version=2')

        # Only the preview computed under this lock determines which IDs to write.
        new_ids = set(preview['new_ids'])
        update_ids = set() if keep_existing else {item['id'] for item in preview['conflicts']}
        for row in rows:
            rid = row['id']
            if rid not in new_ids and rid not in update_ids:
                continue
            research = {key: row[key] for key in CSV_RESEARCH}
            if rid in new_ids:
                personal = {key: row[key] for key in PERSONAL}
                db.execute('INSERT INTO jobs(id,research,updated_at) VALUES (?,?,?)',
                           (rid, dump(research), now()))
                db.execute('INSERT INTO personal(job_id,payload,updated_at) VALUES (?,?,?)',
                           (rid, dump(personal), now()))
            else:
                previous, revision = db.execute('SELECT research,version FROM jobs WHERE id=?', (rid,)).fetchone()
                browser_integer(revision + 1)
                # Retain fields outside the 26-column CSV, including deadline evidence.
                merged = {**json.loads(previous), **research}
                db.execute('UPDATE jobs SET research=?,version=version+1,updated_at=? WHERE id=?',
                           (dump(merged), now(), rid))

        imported = db.execute(
            'INSERT INTO imports(imported_at,source_name,sha256,row_count,added,updated) VALUES (?,?,?,?,?,?)',
            (now(), Path(source_name).name, hashlib.sha256(data).hexdigest(),
             counts['rows'], counts['added'], counts['updated']))
        browser_integer(imported.lastrowid)
        log(db, 'csv_import', detail=dump({
            **counts, 'skipped': counts.get('skipped', 0), 'personal_existing': 'preserved',
            'missing_ids': 'retained', 'pre_import_backup': backup_name, 'accepted_preview': accept_preview,
        }))
    if backup_name:
        counts['pre_import_backup'] = backup_name
    return counts


def jobs(db):
    """Join both halves of a job for the owner. Shared research uses export_research."""
    rows = db.execute('SELECT j.*, p.payload, p.version AS personal_version '
                      'FROM jobs j LEFT JOIN personal p ON p.job_id=j.id ORDER BY j.id')
    result = []
    for row in rows:
        research, personal = stored_fields(row['research'], row['payload'])
        selection = personal_selection(personal)
        result.append({
            'id': row['id'], 'research': research,
            'research_version': row['version'], 'personal_version': row['personal_version'],
            'personal': {key: personal.get(key, '') for key in PERSONAL},
            'cover_letter_draft': personal.get('cover_letter_draft', ''),
            'viewer_favorite': personal.get('viewer_favorite') == 'yes',
            'selection': selection, 'favorite': selection == 'saved',
        })
    return result


def audit_detail(raw):
    # Older saves used free text. Restoring a backup intentionally doesn't
    # validate audit payloads, so none may be passed through to the browser.
    try:
        detail = json.loads(raw.decode('utf-8'), object_pairs_hook=unique_json_object)
    except (ValueError, RecursionError):
        return {}
    return detail if isinstance(detail, dict) else {}


def add_proposal_history(updates, seen, rid, detail):
    pid = detail.get('proposal_id')
    proposal = updates.get(pid) if type(pid) is int else None
    if not proposal or proposal['job_id'] != rid:
        return
    if pid in seen:
        proposal.pop('before', None)  # Multiple acceptance records are ambiguous.
        return
    seen.add(pid)
    if type(detail.get('base_version')) is not int or detail['base_version'] != proposal['base_version']:
        return
    patch = proposal['patch']
    try:
        before = strings(detail.get('before'), set(patch) - {'evidence', 'added_on'}, historical=True)
        dump(before).encode('utf-8')  # Reject unpaired surrogates decoded from JSON escapes.
    except ValueError:
        return
    if all(patch[key] != value for key, value in before.items()):
        proposal['before'] = before


def correction_marker(value):
    return isinstance(value, str) and re.fullmatch(r'EDIT-[0-9A-F]{16}', value) is not None


def add_workspace_history(db, snapshot):
    """Project the audit into the UI snapshot only, under its existing read lock."""
    for job in snapshot['jobs']:
        job['activity'] = []
    updates = {p['id']: p for p in snapshot['proposals']
               if p['state'] == 'accepted' and p['base_version'] > 0}
    by_id = {p['id']: p for p in snapshot['proposals']}
    seen_updates = set()
    current = {job['id']: job for job in snapshot['jobs']}
    seen_corrections = set()
    seen_creations = set()
    # Reverse insertion order also disambiguates writes within the same second.
    # Read unvalidated text as bytes to isolate even malformed UTF-8 to its row.
    rows = db.execute("""
        SELECT a.id, a.action, j.id, CAST(a.occurred_at AS BLOB), CAST(a.detail AS BLOB)
        FROM audit a JOIN jobs j ON j.id = a.job_id
        WHERE a.action IN ('manual_create', 'personal_save', 'selection_save', 'proposal_accepted',
                           'proposal_as_update', 'manual_research_correction')
        ORDER BY a.id DESC
    """)
    for seq, action, rid, timestamp, raw in rows:
        if action == 'manual_research_correction':
            # Only identify the write that produced this exact version. Never
            # return unvalidated audit text or attribute a later revision to it.
            if rid in seen_corrections or rid not in current:
                continue
            seen_corrections.add(rid)
            job, detail = current[rid], audit_detail(raw)
            base, marker = detail.get('base_version'), detail.get('edit_id')
            if type(base) is int and base+1 == job['research_version'] and correction_marker(marker):
                job['last_correction_id'] = marker
            continue
        if action == 'proposal_accepted':
            add_proposal_history(updates, seen_updates, rid, audit_detail(raw))
            continue
        if action == 'proposal_as_update':
            link = audit_detail(raw)
            source, update = link.get('original'), link.get('update')
            if type(source) is int and type(update) is int and source < update:
                old, new = by_id.get(source), by_id.get(update)
                if (old and old['state'] == 'rejected' and old['base_version'] == 0
                        and new and new['job_id'] == rid and new['base_version'] > 0
                        and old['sources'] == new['sources'] and old['rationale'] == new['rationale']):
                    old['update_id'] = update
                    new['original_id'] = source
            continue

        job = current.get(rid)
        if job is None or not 0 < seq < 2**53:
            continue
        recent = job['activity']
        # A draft can outlive many later notes. Stop looking for its last edit
        # once we have a validated changed-field record in this reverse scan.
        find_draft = action == 'personal_save' and job['cover_letter_draft'] and 'last_draft_seq' not in job
        if len(recent) >= ACTIVITY_LIMIT and action != 'manual_create' and not find_draft:
            continue
        try:
            at = datetime.fromisoformat(timestamp.decode('ascii'))
        except ValueError:
            continue
        if at.tzinfo is None:
            continue
        if action == 'manual_create':
            # Keep the original creation order even after it leaves the short history.
            if rid in seen_creations:
                job.pop('manual_create_seq', None)  # Ambiguous audit.
            else:
                job['manual_create_seq'] = seq
                seen_creations.add(rid)
        event = {'action': action, 'at': at.isoformat(), 'seq': seq}
        if action == 'personal_save':
            fields = audit_detail(raw).get('fields')
            if (isinstance(fields, list) and all(key in PERSONAL_EDIT_FIELDS for key in fields)
                    and len(set(fields)) == len(fields)):
                event['fields'] = fields
                if find_draft and 'cover_letter_draft' in fields:
                    job['last_draft_seq'] = seq
        elif action == 'selection_save':
            decision = audit_detail(raw).get('decision')
            if decision in ('saved', 'pass', 'undecided'):
                event['decision'] = decision
        if len(recent) < ACTIVITY_LIMIT:
            recent.append(event)


def read_catalog_sidecar(database_path, suffix, limit):
    """Read optional local metadata without following symlinks or opening devices."""
    path = database_path.with_name(database_path.name + suffix)
    try:
        if not stat.S_ISREG(path.lstat().st_mode):
            return None
        # A concurrent replacement must not open a symlink or block on a pipe.
        flags = getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0)
        with open(path, 'rb', opener=lambda filename, mode: os.open(filename, mode | flags)) as source:
            if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
                return None
            raw = source.read(limit + 1)
        if len(raw) > limit:
            return None
        document = strict_json(raw.decode('utf-8'))
        if not isinstance(document, dict):
            return None
        label = document.get('label')
        if (not isinstance(label, str) or len(label) > MAX_REVIEW_LIST_LABEL_LENGTH
                or not label.strip() or not label.isprintable()):
            return None
        return document
    except (OSError, ValueError, RecursionError):
        return None


def load_review_list(database_path, current_jobs):
    """Return a validated local list scoped to this catalog snapshot."""
    document = read_catalog_sidecar(database_path, '.review-list.json', MAX_REVIEW_LIST_BYTES)
    if not document or set(document) != {'label', 'ids'}:
        return None
    try:
        ids = document['ids']
        if not isinstance(ids, list) or not ids:
            return None
        selected_ids = {valid_id(rid) for rid in ids}
        if len(selected_ids) != len(ids) or not selected_ids <= {job['id'] for job in current_jobs}:
            return None
    except (OSError, ValueError, RecursionError):
        return None
    return document


def add_recommendations(database_path, current_jobs):
    """Attach private research to the view only. Skip identities changed since matching."""
    document = read_catalog_sidecar(database_path, '.recommendations.json', MAX_INTAKE_BYTES)
    if not document or not isinstance(document.get('jobs'), dict):
        return
    ranks = set()
    entries = document['jobs']
    identity = ('employer', 'title', 'url')
    for entry in entries.values():
        if not isinstance(entry, dict) or set(entry) != {*identity, 'rank', 'note', 'sources'}:
            return
        rank, note, sources = entry['rank'], entry['note'], entry['sources']
        if (type(rank) is not int or rank < 1 or rank in ranks
                or not isinstance(note, str) or not note.strip()
                or not isinstance(sources, list) or not all(map(valid_proposal_source_url, sources))):
            return
        ranks.add(rank)
    for job in current_jobs:
        entry = entries.get(job['id'])
        if entry and all(entry[key] == job['research'].get(key) for key in identity):
            job['recommendation'] = dict(label=document['label'], rank=entry['rank'],
                                         note=entry['note'], sources=entry['sources'])


def workspace_snapshot(db):
    """Read the private browser view without mixing revisions from a concurrent CLI write."""
    with db:
        db.execute('BEGIN')
        snapshot = {
            'jobs': jobs(db),
            'proposals': proposals(db),
            'snippets': snippets(db),
            'imports': [dict(row) for row in db.execute('SELECT * FROM imports ORDER BY id DESC LIMIT 10')],
        }
        add_workspace_history(db, snapshot)
    return snapshot


def add_catalog_context(snapshot, active):
    """Derive filters, local links and private annotations after releasing the read lock."""
    for job in snapshot['jobs']:
        job['catalog'] = catalog_metadata(job['research'])
        # A link must identify the file and job without exposing either in the URL.
        local_key = active['file_key'] + '\0' + job['id']
        job['local_ref'] = hashlib.sha256(local_key.encode()).hexdigest()[:32]
    path = Path(active['path'])
    review_list = load_review_list(path, snapshot['jobs'])
    if review_list is not None:
        snapshot['review_list'] = review_list
    add_recommendations(path, snapshot['jobs'])


def research_fingerprint(rid, version, research):
    """Bind a proposal to the exact research projection the exporter shared."""
    snapshot = sorted(shareable_research(research).items())
    return hashlib.sha256(dump([rid,version,snapshot]).encode()).hexdigest()


def export_research(db, selected_ids=None):
    """Minimal update context, not a backup or a guarantee of anonymization."""
    rows=list(db.execute('SELECT id,research,version FROM jobs ORDER BY id'))
    requested=None if selected_ids is None else set(selected_ids)
    if requested is not None:
        if not requested or any(not isinstance(rid,str) or not rid for rid in requested):
            raise ValueError('Mindestens eine nichtleere Stellen-ID erforderlich')
        unknown=requested-{r[0] for r in rows}
        if unknown:
            raise ValueError('Unbekannte Stellen-IDs: '+', '.join(sorted(unknown)))
        rows=[r for r in rows if r[0] in requested]
    exported_jobs = []
    for rid,raw,version in rows:
        research = shareable_research(json.loads(raw))
        exported_jobs.append({'id':rid,'research_version':version,'research':research,
                              'base_fingerprint':research_fingerprint(rid,version,research)})
    document={'schema_version':1,'kind':'research_snapshot','exported_at':now(),
              'notice':'Exportzeit ist kein Quellenprüfdatum. Freitexte können persönliche Angaben enthalten; vor Weitergabe prüfen.',
              'jobs':exported_jobs}
    if requested is not None:
        document['selection']={'mode':'ids','requested_ids':sorted(requested)}
    return document

def viewer_favorite_ids(raw):
    if len(raw)>1024*1024:
        raise ValueError('Sternchen-Datei maximal 1 MB')
    try:
        ids=strict_json(raw)
    except (ValueError,UnicodeError,RecursionError):
        raise ValueError('Sternchen-Datei muss ein JSON-Array mit IDs sein') from None
    if not isinstance(ids,list) or len(ids)>10000:
        raise ValueError('Sternchen-Datei muss ein Array mit höchstens 10000 IDs sein')
    for rid in ids:valid_id(rid)
    return sorted(set(ids))

def preview_viewer_favorites(db, ids):
    known={r[0] for r in db.execute('SELECT id FROM jobs')}
    return {'matched_ids':[rid for rid in ids if rid in known],
            'unmatched_ids':[rid for rid in ids if rid not in known],
            'empty_export':not ids,'matching':'Nur exakte IDs, keine Identitätsprüfung oder Zusammenführung'}

def copy_viewer_favorites(source, target, raw):
    ids=viewer_favorite_ids(raw)
    # Restore creates a full, exclusive new copy. The source itself stays the backup.
    # Opening a schema-1 copy may migrate that copy only, never the source.
    restore(source,target)
    db=connect(target)
    try:
        init(db)
        report=preview_viewer_favorites(db,ids)
        changed=[]
        with db:
            db.execute('BEGIN IMMEDIATE')
            for rid in report['matched_ids']:
                row=db.execute('SELECT payload,version FROM personal WHERE job_id=?',(rid,)).fetchone()
                payload=json.loads(row['payload'])
                if payload.get('viewer_favorite')=='yes':continue
                browser_integer(row['version'] + 1)
                payload['viewer_favorite']='yes'
                db.execute('UPDATE personal SET payload=?,version=version+1,updated_at=? WHERE job_id=?',(dump(payload),now(),rid))
                changed.append(rid)
            log(db,'viewer_favorites_copy',detail=dump({'matched':len(report['matched_ids']),'unmatched_ids':report['unmatched_ids'],'added':len(changed),'source_sha256':hashlib.sha256(raw).hexdigest()}))
        return {**report,'added_ids':changed,'path':str(target),'active_unchanged':True}
    finally:db.close()

class WriteConflict(ValueError):
    """A valid write no longer matches the current workspace."""


class PersonalConflict(WriteConflict):
    def __init__(self):
        super().__init__('Zwischenzeitlich geändert oder unbekannte ID. Bitte den gespeicherten Stand prüfen.')


def update_personal_fields(db, rid, version, changes, action):
    """Merge validated fields under the same version guard for catalog and editor writes."""
    valid_id(rid)
    if type(version) is not int or not 1 <= version < 2**63:
        raise ValueError('Gültige persönliche Versionsnummer erforderlich')
    with db:
        db.execute('BEGIN IMMEDIATE')
        existing = db.execute('SELECT payload FROM personal WHERE job_id=? AND version=?',
                              (rid, version)).fetchone()
        if not existing:
            raise PersonalConflict()
        browser_integer(version + 1)
        previous = json.loads(existing['payload'])
        personal = {**previous, **changes}
        # Compare inside the version guard. Never duplicate private text in the audit.
        if action == 'selection_save':
            detail = {'decision': personal_selection(personal)}
        else:
            detail = {'fields': [key for key in PERSONAL_EDIT_FIELDS
                                 if key in changes and changes[key] != previous.get(key, '')]}
        db.execute('UPDATE personal SET payload=?,version=version+1,updated_at=? WHERE job_id=?',
                   (dump(personal), now(), rid))
        event = log(db, action, rid, dump(detail))
    return version + 1, {**event, **detail}


def save_selection(db, body):
    if not isinstance(body, dict) or set(body) != {'id', 'version', 'decision'}:
        raise ValueError('Auswahl benötigt genau ID, persönliche Version und Entscheidung')
    decision = body['decision']
    changes = selection_changes(decision)
    version, event = update_personal_fields(db, body['id'], body['version'], changes, 'selection_save')
    return {'id': body['id'], 'version': version, 'decision': decision, 'event': event}


def save_personal(db, rid, payload, version, cover_letter_draft=None, favorite=None):
    strings(payload, PERSONAL)
    if set(payload) != set(PERSONAL):
        raise ValueError('Alle persönlichen Felder erforderlich')
    if cover_letter_draft is not None and (not isinstance(cover_letter_draft,str) or len(cover_letter_draft)>50000 or '\x00' in cover_letter_draft):
        raise ValueError('Anschreiben-Entwurf muss Text bis 50.000 Zeichen sein')
    if favorite is not None and type(favorite) is not bool:
        raise ValueError('Sternauswahl muss wahr oder falsch sein')
    changes = dict(payload)
    if cover_letter_draft is not None:
        changes['cover_letter_draft'] = cover_letter_draft
    if favorite is not None:
        changes['favorite'] = 'yes' if favorite else 'no'
        # Older editors echo favorite=False for declined jobs when saving other fields.
        if favorite:
            changes['declined'] = 'no'
    version, event = update_personal_fields(db, rid, version, changes, 'personal_save')
    return {'id': rid, 'version': version, 'event': event}

class DuplicateWarning(ValueError):
    def __init__(self, matches):
        super().__init__('Mögliche Dublette: bestehende Stelle prüfen oder ausdrücklich separat speichern')
        self.matches = matches

def identity_text(text):
    # Different keyboards can express the same accent with one or several
    # characters. Normalize only the comparison key. Accents remain significant.
    return normalize('NFC', ' '.join(text.casefold().split()))

def identity_url(url):
    if not url:
        return ''
    p = urlsplit(url)
    # Warning only: ignore scheme and trailing slash, preserve path case and query.
    return (p.netloc.casefold(),p.path.rstrip('/'),p.query)

def identity_signals(fields):
    if fields.get('url'):
        yield 'gleicher Anzeigenlink', identity_url(fields['url'])
    employer = identity_text(fields.get('employer', ''))
    title = identity_text(fields.get('title', ''))
    if employer and title:
        yield 'gleicher Arbeitgeber und Titel', (employer, title)


def duplicate_reasons(fields, other):
    other_signals = set(identity_signals(other))
    return [reason for reason, key in identity_signals(fields) if (reason, key) in other_signals]


class DuplicateIndex:
    """One read of the catalog per snapshot. Never cache across transactions."""

    def __init__(self, jobs_by_id):
        self.jobs = jobs_by_id
        self.by_signal = {}
        for rid, (research, _) in jobs_by_id.items():
            for signal in identity_signals(research):
                self.by_signal.setdefault(signal, []).append(rid)

    def matches(self, fields, exclude_id=None, *, offer_update=False):
        reasons = {}
        for signal in identity_signals(fields):
            for rid in self.by_signal.get(signal, ()):
                if rid != exclude_id:
                    reasons.setdefault(rid, []).append(signal[0])
        matches = []
        for rid in sorted(reasons):
            saved, version = self.jobs[rid]
            row = {'id': rid, 'employer': saved.get('employer', ''), 'title': saved.get('title', ''),
                   'reasons': reasons[rid], 'research_version': version}
            if offer_update:
                row['update_fields'] = list(update_options(fields, saved))
            matches.append(row)
        return matches


def research_by_id(db):
    return {rid: (json.loads(raw), version)
            for rid, raw, version in db.execute('SELECT id,research,version FROM jobs ORDER BY id')}


def duplicate_matches(db, fields, exclude_id=None, *, offer_update=False):
    return DuplicateIndex(research_by_id(db)).matches(fields, exclude_id, offer_update=offer_update)


def check_duplicates(matches, confirmed_duplicates=None, confirmed_versions=None):
    confirmed_duplicates = [] if confirmed_duplicates is None else confirmed_duplicates
    if not isinstance(confirmed_duplicates,list) or any(not isinstance(x,str) for x in confirmed_duplicates) or len(set(confirmed_duplicates)) != len(confirmed_duplicates):
        raise ValueError('Ungültige Dublettenbestätigung')
    ids=sorted(x['id'] for x in matches)
    if confirmed_versions is not None and (not isinstance(confirmed_versions, dict) or
                                           any(type(v) is not int for v in confirmed_versions.values())):
        raise ValueError('Ungültige Versionsangaben zu möglichen Dubletten')
    versions = {match['id']: match['research_version'] for match in matches} if confirmed_versions is not None else None
    if ids != sorted(confirmed_duplicates) or versions != confirmed_versions:
        if matches: raise DuplicateWarning(matches)
        raise ValueError('Dublettenstand hat sich geändert. Erneut ohne Bestätigung prüfen.')
    return ids

class FutureCheckDate(ValueError):
    """Report the exact calendar that rejected a check, even near midnight."""
    def __init__(self, message, today):
        super().__init__(message)
        self.calendar = {'calendar_today': today.isoformat(), 'calendar_timezone': calendar_timezone()}


def validate_manual_deadline(patch):
    """Only the employer deadline is attested here, never the listing as a whole."""
    url, checked = patch.get('deadline_source_url', ''), patch.get('deadline_checked_on', '')
    if url and not valid_proposal_source_url(url):
        raise ValueError('Frist braucht einen gültigen http(s)-Quellenlink')
    validate_deadline_patch(patch, [{'url':url, 'checked_at':checked}])
    if checked:
        today = calendar_today()
        if checked > today.isoformat():
            raise FutureCheckDate('Frist-Prüftag darf nicht in der Zukunft liegen', today)


def create_manual(db, fields, confirmed_duplicates=None, confirmed_versions=None, *, local_id=None, language='de'):
    """Reserve a random local ID before sending the form so a lost response can
    be checked by identity. Old clients can still ask the server for an ID."""
    if local_id is not None and (not isinstance(local_id, str) or
                                 not re.fullmatch(r'LOCAL-[A-F0-9]{16}', local_id)):
        raise ValueError('Ungültige ID für eine manuell erfasste Stelle')
    strings(fields, (*MANUAL_FIELDS, *MANUAL_OPTIONAL_RESEARCH, *PERSONAL))
    if not set(MANUAL_FIELDS) <= fields.keys():
        raise ValueError('Manuelle Erfassung benötigt die dokumentierten Grundfelder')
    fields = {k:(v if k in ('notes','next_step') else v.strip()) for k,v in fields.items()}
    if not fields['employer'] or not fields['title']:
        raise ValueError('Arbeitgeber und Titel sind erforderlich')
    validate_manual_deadline(fields)
    for key, label in (('followup_on', 'Wiedervorlage'), ('applied_on', 'Bewerbungsdatum')):
        value = fields.get(key, '')
        if value and valid_calendar_day(value, label).year < 1000:
            raise ValueError(f'{label} benötigt ein Jahr zwischen 1000 und 9999')
    # Hold a short write lock so warning and insertion use the same current state.
    with db:
        db.execute('BEGIN IMMEDIATE')
        rid = local_id or 'LOCAL-' + secrets.token_hex(8).upper()
        if db.execute('SELECT 1 FROM jobs WHERE id=? UNION ALL SELECT 1 FROM proposals WHERE job_id=? LIMIT 1',
                      (rid, rid)).fetchone():
            raise IntakeConflict('Die Stellen-ID ist bereits belegt. Bitte den gespeicherten Stand prüfen.')
        ids=check_duplicates(duplicate_matches(db,fields,offer_update=True),confirmed_duplicates,confirmed_versions)
        research, personal = manual_records(fields, calendar_today().isoformat(), language)
        db.execute('INSERT INTO jobs(id,research,updated_at) VALUES (?,?,?)',(rid,dump(research),now()))
        db.execute('INSERT INTO personal(job_id,payload,updated_at) VALUES (?,?,?)',(rid,dump(personal),now()))
        log(db,'manual_create',rid,dump({'duplicate_ids_explicitly_confirmed':ids,'provenance':'manual_unverified'}))
    return {'id':rid,'created':True}

def correct_research(db, rid, version, patch, reason, confirmed_duplicates=None, review=None, *,
                     confirmed_versions=None, edit_id=None, language='de'):
    """Manual research edit; optional user-reported source check, never automatic verification."""
    valid_id(rid);strings(patch,CORRECTION_FIELDS)
    if edit_id is not None and not correction_marker(edit_id):
        raise ValueError('Ungültige Kennung für Korrektur')
    if type(version) is not int or version<1 or (not patch and review is None):
        raise ValueError('Rechercheversion und Korrektur oder Quellenprüfung erforderlich')
    if review is not None:
        strings(review, ('url','checked_on'))
        if set(review) != {'url','checked_on'} or not valid_proposal_source_url(review['url']):
            raise ValueError('Quellenprüfung braucht einen http(s)-Quellenlink und Prüftag')
        if valid_calendar_day(review['checked_on'], 'Prüftag').year < 1000:
            raise ValueError('Prüftag benötigt ein Jahr zwischen 1000 und 9999')
        today = calendar_today()
        if review['checked_on'] > today.isoformat():
            raise FutureCheckDate('Prüftag darf nicht in der Zukunft liegen', today)
    validate_manual_deadline(patch)
    if not isinstance(reason,str) or not reason.strip() or len(reason)>2000 or '\x00' in reason:
        raise ValueError('Kurze Korrekturbegründung erforderlich (maximal 2000 Zeichen)')
    patch={k:(v.strip() if k!='requirements' else v) for k,v in patch.items()}
    if any(k in patch and not patch[k] for k in ('employer','title')):
        raise ValueError('Arbeitgeber und Titel dürfen nicht leer sein')
    with db:
        db.execute('BEGIN IMMEDIATE')
        current=db.execute('SELECT research,version FROM jobs WHERE id=?',(rid,)).fetchone()
        if current is None or current['version']!=version:
            raise WriteConflict('Recherche zwischenzeitlich geändert oder unbekannte ID. Bitte Stand prüfen.')
        previous=json.loads(current['research'])
        changes={k:v for k,v in patch.items() if v!=previous.get(k,'')}
        receipt={'id':rid,**({'edit_id':edit_id} if edit_id else {})}
        if not changes and review is None:return {**receipt,'version':version,'changed':False}
        browser_integer(version + 1)
        merged={**previous,**changes}
        duplicates=check_duplicates(duplicate_matches(db,merged,rid),confirmed_duplicates,confirmed_versions)
        merged.update(correction_provenance(
            previous, changes, reason.strip(), review, calendar_today().isoformat(), language))
        # New values were validated above. An unrelated old link must not
        # prevent correction of another field. Never truncate the history.
        strings(merged, RESEARCH, historical=True)
        db.execute('UPDATE jobs SET research=?,version=version+1,updated_at=? WHERE id=?',(dump(merged),now(),rid))
        log(db,'manual_research_correction',rid,dump({'base_version':version,'reason':reason.strip(),
            **({'edit_id':edit_id} if edit_id else {}),
            'before':{k:previous.get(k,'') for k in changes},'after':changes,
            'duplicate_ids_explicitly_confirmed':duplicates,'source_review':review,
            'previous_checked_on':previous.get('checked_on',''),'checked_on':merged['checked_on']}))
    return {**receipt,'version':version+1,'changed':True}

def validate_proposal_document(document, *, staged_day=None):
    if isinstance(document, dict):
        if document.get('kind') == 'research_snapshot':
            raise ValueError('Rechercheauszug erkannt. Nutze das JSON-Beispiel, um daraus Änderungen mit Quellen vorzuschlagen.')
        if document.get('kind') == 'local_editor_copy':
            raise ValueError('Eingabekopie erkannt. Übertrage die gewünschten Angaben von Hand in den passenden Editor.')
        if set(document) == {'schema_version', 'exported_at', 'jobs'}:
            raise ValueError('Privater Stellenexport erkannt. Für Recherchevorschläge bitte das JSON-Beispiel verwenden.')
    if (not isinstance(document,dict) or set(document) != {'schema_version','proposals'}
            or type(document['schema_version']) is not int or document['schema_version'] not in (1, 2)):
        raise ValueError('Vorschlagsschema muss Version 1 oder 2 sein')
    # Version 1 stays readable, including earlier decisions in backups.
    # CSV and version 2 share an explicit base for each entry.
    fields = {'id','base_version','research','sources','rationale'}
    fingerprinted = document['schema_version'] == 2
    if fingerprinted:
        fields.add('base_fingerprint')
    entries = document['proposals']
    if not isinstance(entries, list) or not 1 <= len(entries) <= MAX_PROPOSALS:
        raise ValueError('1–100 Vorschläge pro Datei erlaubt')
    seen = set()
    clean = []
    latest_day = staged_day if staged_day is not None else calendar_today()
    def date_limit(field):
        if staged_day is not None:
            return ValueError(field+' darf nicht nach dem Tag der Vormerkung liegen')
        return FutureCheckDate(field+f' darf nicht in der Zukunft liegen ({calendar_timezone()})', latest_day)
    for p in entries:
        if not isinstance(p, dict) or set(p) != fields:
            if fingerprinted:
                raise ValueError('Felder für Version 2: id, base_version, base_fingerprint, research, sources, rationale')
            raise ValueError('Vorschlagsfelder: id, base_version, research, sources, rationale')
        if fingerprinted and not isinstance(p['base_fingerprint'], str):
            raise ValueError('base_fingerprint muss Text sein. Bei neuen Stellen leer lassen.')
        rid = valid_id(p['id'])
        if rid in seen:
            raise ValueError('Doppelte ID in Vorschlagsdatei')
        seen.add(rid)
        if type(p['base_version']) is not int or p['base_version'] < 0:
            raise ValueError('base_version muss eine nichtnegative Ganzzahl sein (0 für neue Stellen)')
        patch = proposal_patch(p['research'], p['base_version'])
        if not isinstance(p['rationale'], str) or not p['rationale'].strip() or len(p['rationale']) > 10000 or '\x00' in p['rationale']:
            raise ValueError('Begründung fehlt oder zu lang')
        sources = p['sources']
        if not isinstance(sources, list) or not 1 <= len(sources) <= 20:
            raise ValueError('1–20 Quellen erforderlich')
        for source in sources:
            if not isinstance(source,dict) or set(source) != {'url','checked_at','note'} or not valid_proposal_source_url(source['url']):
                raise ValueError('Quelle benötigt url, checked_at, note; nur http(s)')
            if not isinstance(source['note'],str) or not source['note'].strip() or len(source['note']) > 10000 or '\x00' in source['note']:
                raise ValueError('Quellennotiz erforderlich')
            if not source['checked_at']:
                raise ValueError('Tatsächlichen historischen Quellen-Prüftag in checked_at angeben (YYYY-MM-DD)')
            try:
                # The original JSON contract allowed unpadded month and day.
                checked_date = (valid_calendar_day(source['checked_at'], 'checked_at') if fingerprinted else
                                datetime.strptime(source['checked_at'],'%Y-%m-%d').date())
            except (ValueError,TypeError):
                raise ValueError('Quellendatum in checked_at benötigt einen Kalendertag (YYYY-MM-DD)') from None
            if staged_day is None and checked_date.year < 1000:
                raise ValueError('Quellen-Prüfdatum benötigt ein Jahr zwischen 1000 und 9999')
            if checked_date > latest_day:
                raise date_limit('Quellen-Prüfdatum')
        for field in ('checked_on','added_on'):
            if not patch.get(field):
                continue
            day = valid_calendar_day(patch[field], field)
            if staged_day is None and day.year < 1000:
                raise ValueError(field+' benötigt ein Jahr zwischen 1000 und 9999')
            if day > latest_day:
                raise date_limit(field)
        validate_deadline_patch(patch, sources)
        # SQLite and the browser both need UTF-8 text, including strings decoded from JSON escapes.
        dump(p).encode('utf-8')
        clean.append(p)
    return clean


def read_intake_csv(text):
    # csv.reader(strict=True) still accepts stray quotes in unquoted cells.
    # Validate the field grammar before parsing values, including quoted newlines.
    field = re.compile(r'(?:[^",\r\n]*|"(?:[^"]|"")*")(?:,|\r\n|\r|\n|\Z)')
    offset = 0
    while offset < len(text):
        match = field.match(text,offset)
        if match is None:
            raise ValueError('CSV enthält ein falsch gesetztes Anführungszeichen')
        offset = match.end()
    reader = csv.DictReader(io.StringIO(text,newline=''),strict=True)
    required = set(INTAKE_CSV_REQUIRED)
    allowed = required | {'base_fingerprint'} | set(INTAKE_CSV_RESEARCH)
    document = {'schema_version':2,'proposals':[]}
    try:
        headers = reader.fieldnames or []
        if headers == list(FIELDS):
            raise ValueError('Private Stellentabelle erkannt. Nutze das CSV-Beispiel für Recherchevorschläge. Für den Bestandsimport siehe Handbuch.')
        if len(headers) != len(set(headers)):
            raise ValueError('CSV enthält doppelte Spaltenüberschriften')
        if set(headers) - allowed:
            raise ValueError('Unbekannte CSV-Spalten; persönliche und verwaltete Felder sind nicht erlaubt')
        missing = [header for header in INTAKE_CSV_REQUIRED if header not in headers]
        if missing:
            raise ValueError('Fehlende CSV-Pflichtspalten: '+', '.join(missing))
        for row in reader:
            line = reader.line_num
            if len(document['proposals']) == MAX_PROPOSALS:
                raise ValueError('1–100 Vorschläge pro Datei erlaubt')
            if None in row or None in row.values():
                raise ValueError(f'CSV-Zeile {line}: falsche Spaltenzahl')
            if not re.fullmatch(r'(?:0|[1-9][0-9]{0,18})',row['base_version']):
                raise ValueError(f'CSV-Zeile {line}: base_version benötigt eine nichtnegative Ganzzahl (0 für neu)')
            if not row['checked_at'].strip():
                raise ValueError(f'CSV-Zeile {line}: Tatsächlichen historischen Quellen-Prüftag in checked_at angeben (YYYY-MM-DD)')
            valid_calendar_day(row['checked_at'],f'Quellendatum in CSV-Zeile {line} (checked_at)')
            document['proposals'].append({
                'id':row['id'],'base_version':int(row['base_version']),
                'base_fingerprint':row.get('base_fingerprint',''),
                'research':{key:row[key] for key in INTAKE_CSV_RESEARCH if row.get(key,'').strip()},
                'sources':[{'url':row['source_url'],'checked_at':row['checked_at'],'note':row['source_note']}],
                'rationale':row['rationale'],
            })
    except csv.Error:
        raise ValueError(f'CSV-Zeile {reader.line_num}: ungültiges CSV-Format oder Feld zu groß') from None
    return document


def unique_json_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError('JSON enthält doppelte Feldnamen')
    return result


def strict_json(raw):
    """Decode input unambiguously, including escaped text and numeric IDs."""
    def check(value, depth=0):
        if isinstance(value, (dict, list)):
            # The deepest supported structure is a proposal source object
            # inside proposals[] -> proposal -> sources[] -> source.
            if depth >= 5:
                raise ValueError('JSON ist zu tief verschachtelt')
            if isinstance(value, dict):
                for key in value:
                    key.encode('utf-8')
                value = value.values()
            for item in value:
                check(item, depth + 1)
        elif isinstance(value, str):
            # JSON escapes may decode to a lone surrogate even in valid UTF-8.
            value.encode('utf-8')
        elif type(value) is int:
            browser_integer(value, -MAX_SAFE_INTEGER)
        elif isinstance(value, float) and not math.isfinite(value):
            raise ValueError('JSON enthält eine ungültige Zahl')

    try:
        value = json.loads(raw, object_pairs_hook=unique_json_object)
        check(value)
        return value
    except json.JSONDecodeError as exc:
        raise ValueError(f'Ungültiges JSON in Zeile {exc.lineno}, Spalte {exc.colno}') from None
    except UnicodeError:
        raise ValueError('JSON enthält ungültige Unicode-Zeichen') from None
    except RecursionError:
        raise ValueError('JSON ist zu tief verschachtelt') from None


def read_intake_request(body, *, staging):
    expected = {'format','text','preview_token'} if staging else {'format','text'}
    if not isinstance(body,dict) or set(body) != expected or body['format'] not in ('csv','json'):
        raise ValueError('Rechercheimport braucht format (csv oder json) und text; beim Vormerken auch preview_token')
    text = body['text']
    if not isinstance(text,str) or not text.strip() or '\x00' in text:
        raise ValueError('Recherchedatei braucht nichtleeren UTF-8-Text')
    raw = text.encode('utf-8')
    if len(raw) > MAX_INTAKE_BYTES:
        raise ValueError('Recherchedatei maximal 1 MiB')
    if staging and (not isinstance(body['preview_token'],str) or
            not re.fullmatch(r'[a-f0-9]{64}',body['preview_token'])):
        raise ValueError('Gültigen Vorschautoken angeben')
    if text.startswith('\ufeff'):
        text = text[1:]
    document = read_intake_csv(text) if body['format'] == 'csv' else strict_json(text)
    input_hash = hashlib.sha256(body['format'].encode() + b'\0' + raw).hexdigest()
    return validate_proposal_document(document), input_hash


def proposal_target_issues(entry, current_version, pending_ids):
    rid = entry['id']
    issues = []
    if entry['base_version'] != current_version:
        issues.append(('stale_base_version',f'Veraltete Basis für {rid}: aktuell {current_version}. Recherche neu exportieren und abgleichen.'))
    if rid in pending_ids:
        issues.append(('pending_proposal_exists',f'Für {rid} liegt bereits ein offener Vorschlag vor. Zuerst diesen prüfen.'))
    return issues


def proposal_plan(db, entries):
    jobs_by_id = research_by_id(db)
    duplicates = DuplicateIndex(jobs_by_id)
    latest = dict(db.execute('SELECT job_id,MAX(id) FROM proposals GROUP BY job_id'))
    pending = list(db.execute("SELECT job_id,base_version,patch FROM proposals WHERE state='pending' ORDER BY job_id"))
    pending_ids = {row[0] for row in pending}
    pending_candidates = []
    for rid,version,raw in pending:
        previous,current_version = jobs_by_id.get(rid,({},0))
        if version == current_version:
            pending_candidates.append((rid,{**previous,**json.loads(raw)}))

    rows,candidates,snapshot = [],[],[]
    for entry in entries:
        rid = entry['id']
        previous,current_version = jobs_by_id.get(rid,(None,0))
        current = previous or {}
        issues = proposal_target_issues(entry,current_version,pending_ids)
        if 'base_fingerprint' in entry:
            fingerprint = entry['base_fingerprint']
            if entry['base_version'] > 0 and not re.fullmatch(r'[a-f0-9]{64}',fingerprint):
                issues.append(('missing_base_fingerprint','base_fingerprint aus einem aktuellen Rechercheexport für diese ID übernehmen.'))
            elif entry['base_version'] > 0 and fingerprint != research_fingerprint(rid,current_version,current):
                issues.append(('mismatched_base_fingerprint','base_fingerprint passt nicht zur Recherchebasis. Arbeitsdatei prüfen, neu exportieren und abgleichen.'))
            elif entry['base_version'] == 0 and fingerprint:
                issues.append(('unexpected_base_fingerprint','base_fingerprint für neue Stellen leer lassen.'))
        try:
            patch = proposal_effective_patch(entry['research'],entry['sources'],previous)
        except ValueError as exc:
            issues.append(('invalid_provenance',str(exc)))
            patch = {}
        candidate = {**current,**patch}
        candidates.append(candidate)
        snapshot.append([current_version,current,latest.get(rid,0)])
        # A compared job can keep its identity but change its conditions while
        # the preview is open. Bind that research version to the preview too.
        matches = duplicates.matches(candidate,rid)
        pending_reasons = {}
        for other, research in pending_candidates:
            if other != rid and (reasons := duplicate_reasons(candidate, research)):
                pending_reasons.setdefault(other, set()).update(reasons)
        rows.append({
            'id':rid,'base_version':entry['base_version'],'current_version':current_version,'issues':issues,
            'version_only':entry['base_version'] > 0 and 'base_fingerprint' not in entry,
            'duplicate_ids':[m['id'] for m in matches],
            'duplicate_reasons':{m['id']:m['reasons'] for m in matches},
            'duplicate_versions':{m['id']:m['research_version'] for m in matches},
            'batch_duplicate_ids':[],
            'batch_duplicate_reasons':{},
            'pending_duplicate_ids':sorted(pending_reasons),
            'pending_duplicate_reasons':{other:sorted(reasons) for other,reasons in pending_reasons.items()},
            'changes':{key:{'current':current.get(key,''),'incoming':value}
                       for key,value in patch.items() if current.get(key,'') != value},
            'staged_patch':patch,
            'employer':candidate.get('employer',''),'title':candidate.get('title',''),
            'sources':entry['sources'],'rationale':entry['rationale'],
        })
    for index,candidate in enumerate(candidates):
        for other_index in range(index+1,len(candidates)):
            if reasons := duplicate_reasons(candidate,candidates[other_index]):
                for source, target in ((index, other_index), (other_index, index)):
                    other = rows[target]['id']
                    rows[source]['batch_duplicate_ids'].append(other)
                    rows[source]['batch_duplicate_reasons'][other] = reasons
    return rows,snapshot,max(latest.values(),default=0)


def check_proposal(db, document):
    """Keep the CLI readiness report compatible with existing consumers."""
    rows,_,_ = proposal_plan(db,validate_proposal_document(document))
    keys = ('id','base_version','current_version','duplicate_ids','batch_duplicate_ids')
    results = [{**{key:row[key] for key in keys},'issues':[code for code,_ in row['issues']]} for row in rows]
    return {'kind':'proposal_preflight','read_only':True,'snapshot_only':True,'sources_verified':False,
            'ready_to_stage':all(not row['issues'] for row in rows),'proposals':results,
            'version_only_ids':[row['id'] for row in rows if row['version_only']]}


def insert_proposals(db, entries):
    # Keep the actual local day with every proposal, even after moving the
    # database. +00:00 is reserved for historical Berlin-calendar records.
    created_at = calendar_now().isoformat(timespec='seconds')
    if created_at.endswith('+00:00'):
        created_at = created_at[:-6] + 'Z'
    ids = []
    for p in entries:
        cur = db.execute('INSERT INTO proposals(job_id,base_version,patch,sources,rationale,created_at) VALUES (?,?,?,?,?,?)',
                (p['id'],p['base_version'],dump(p['research']),dump(p['sources']),p['rationale'],created_at))
        ids.append(browser_integer(cur.lastrowid))
    log(db,'proposals_staged',detail=dump({'ids':ids}))
    return {'proposal_ids':ids}


def checked_proposal_rows(db, entries):
    rows, _, _ = proposal_plan(db,entries)
    for row in rows:
        if row['issues']:
            raise ValueError(row['issues'][0][1])
    return rows


def stage(db, document):
    clean = validate_proposal_document(document)
    with db:
        db.execute('BEGIN IMMEDIATE')
        return stage_planned(db,clean,checked_proposal_rows(db,clean))


def stage_file(path, document):
    """Reject known conflicts before creating, migrating or chmod'ing a file.

    Check again under the write lock. The initial read can never authorize
    a write against a different version of the data.
    """
    entries = validate_proposal_document(document)
    existing = path.exists()
    key = workspace_file_key(path) if existing else None
    preview = validate_backup(path) if existing else sqlite3.connect(':memory:')
    try:
        preview.row_factory = sqlite3.Row
        if not existing:
            init(preview)
        preview.execute('BEGIN')
        checked_proposal_rows(preview,entries)
    finally:
        preview.close()
    if existing and workspace_file_key(path) != key:
        raise ValueError('Arbeitsdatei nicht mehr eindeutig. Server und Datei prüfen.')
    db = connect(path,mode='existing' if existing else 'new')
    try:
        init(db)
        return stage(db,document)
    finally:
        db.close()


def stage_planned(db, entries, rows):
    """Persist only the effective patch from the same locked preflight."""
    return insert_proposals(db,[{**p,'research':row['staged_patch']} for p,row in zip(entries,rows,strict=True)])


class IntakeConflict(WriteConflict):
    pass


def intake_snapshot(db, entries, input_hash):
    rows,snapshot,proposal_id_floor = proposal_plan(db,entries)
    ready = all(not row['issues'] for row in rows)
    for row in rows:
        row['issues'] = [message for _,message in row['issues']]
    token = None
    if ready:
        path = db.execute('PRAGMA database_list').fetchone()[2]
        if path:
            stat = Path(path).stat()
            target = [path,stat.st_dev,stat.st_ino]
        else:
            target = ['memory',id(db)]
        # Compare the input and the meaningful preview in the write transaction.
        payload = dump([target,input_hash,snapshot,rows]).encode()
        token = hmac.new(INTAKE_PREVIEW_KEY,payload,'sha256').hexdigest()
    return {'ready_to_stage':ready,'preview_token':token,'proposal_id_floor':proposal_id_floor,
            'rows':rows,'read_only':True,'sources_verified':False}


def intake_preview(db, body):
    request = read_intake_request(body,staging=False)
    if db.in_transaction:
        return intake_snapshot(db,*request)
    with db:
        db.execute('BEGIN')
        return intake_snapshot(db,*request)


def intake_stage(db, body):
    entries,input_hash = read_intake_request(body,staging=True)
    with db:
        db.execute('BEGIN IMMEDIATE')
        preview = intake_snapshot(db,entries,input_hash)
        if not preview['ready_to_stage'] or not hmac.compare_digest(preview['preview_token'],body['preview_token']):
            raise IntakeConflict('Vorschau passt nicht mehr zu Datei oder Arbeitsbestand. Eingabe erneut prüfen; nichts vorgemerkt.')
        return stage_planned(db,entries,preview['rows'])

def proposals(db):
    result=[]
    duplicates = None
    for r in db.execute('SELECT * FROM proposals ORDER BY id DESC'):
        p={**dict(r),'patch':json.loads(r['patch']),'sources':json.loads(r['sources'])}
        p['review_block_reason'] = None
        p['duplicates'] = []
        if r['state'] == 'pending':
            current = db.execute('SELECT research,version FROM jobs WHERE id=?',(r['job_id'],)).fetchone()
            try:
                candidate = reviewable_proposal_candidate(p,current)
            except ValueError as exc:
                p['review_block_reason'] = str(exc)
            else:
                if duplicates is None:
                    duplicates = DuplicateIndex(research_by_id(db))
                p['duplicates'] = duplicates.matches(candidate, r['job_id'], offer_update=r['base_version'] == 0)
                if r['base_version'] == 0 and p['duplicates']:
                    # The original decision uses the recorded staging day. Converting
                    # it creates a new proposal under the current workspace calendar.
                    last_check = max(datetime.strptime(s['checked_at'], '%Y-%m-%d').date()
                                     for s in p['sources'])
                    if last_check > calendar_today():
                        p['update_available_on'] = last_check.isoformat()
        result.append(p)
    return result


def proposal_staging_day(created_at):
    # Older builds always wrote UTC seconds with +00:00 and validated against
    # Berlin. New timestamps carry their own local date, with Z for offset zero.
    try:
        created = datetime.fromisoformat(created_at)
        if created.tzinfo is None or created.year < 1000:
            raise ValueError
        if created_at.endswith('+00:00'):
            created = created.astimezone(ZoneInfo('Europe/Berlin'))
        return created.date()
    except ZoneInfoNotFoundError:
        raise ValueError('Für diese frühere Vormerkung fehlen Zeitzonendaten für Europe/Berlin. Bitte die Zeitzonendaten installieren und neu laden.') from None
    except (ValueError,TypeError,OverflowError):
        raise ValueError('Ungültiger Zeitpunkt der Vormerkung') from None


def reviewable_proposal_candidate(proposal, current):
    if (current['version'] if current else 0) != proposal['base_version']:
        raise ValueError('Recherche zwischenzeitlich geändert. Vorschlag verwerfen und auf neuer Basis erstellen.')
    previous = json.loads(current['research']) if current else None
    raw_patch = proposal['patch']
    sources = proposal['sources']
    staged_day = proposal_staging_day(proposal['created_at'])
    try:
        validate_proposal_document({'schema_version':1,'proposals':[{
            'id':proposal['job_id'],'base_version':proposal['base_version'],'research':raw_patch,
            'sources':sources,'rationale':proposal['rationale'],
        }]},staged_day=staged_day)
        effective = proposal_effective_patch(raw_patch,sources,previous,allow_empty=True)
    except ValueError as exc:
        raise ValueError(f'{exc}. Vorschlag verwerfen und neu vormerken.') from None
    candidate = {**(previous or {}),**raw_patch}
    # Old proposals may omit changes now required to preserve provenance.
    # Never approve a change the stored review and accepted history cannot show.
    if candidate != {**(previous or {}),**effective}:
        raise ValueError('Die gespeicherten Änderungen zeigen den erforderlichen Umgang mit früheren Belegen nur teilweise. Vorschlag verwerfen und neu vormerken.')
    return candidate


def propose_as_update(db, body):
    """Replace a pending new listing with an explicitly scoped pending update.

    Only the original stored wording is selectable. No job is created, changed
    or merged. Accepting the replacement still requires normal resolution.
    """
    if not isinstance(body, dict) or set(body) != {'id', 'new_id', 'target_id', 'version', 'fields'}:
        raise ValueError('Vorschlag, neue ID, bestehende ID, Rechercheversion und Feldauswahl benötigt')
    pid, version, fields = body['id'], body['version'], body['fields']
    if type(pid) is not int or type(version) is not int or not (0 < pid < 2**63 and 0 < version < 2**63):
        raise ValueError('Ungültige Vorschlagsnummer oder Rechercheversion')
    if (not isinstance(fields, list) or not fields or not all(isinstance(key, str) for key in fields)
            or len(fields) != len(set(fields))):
        raise ValueError('Mindestens ein Feld auswählen. Jedes Feld nur einmal angeben.')
    new_id, target = valid_id(body['new_id']), valid_id(body['target_id'])
    with db:
        db.execute('BEGIN IMMEDIATE')
        source = db.execute("SELECT * FROM proposals WHERE id=? AND job_id=? AND base_version=0 AND state='pending'",
                            (pid, new_id)).fetchone()
        if not source or db.execute('SELECT 1 FROM jobs WHERE id=?', (new_id,)).fetchone():
            raise IntakeConflict('Die Neuanlage ist nicht mehr offen oder ihre ID ist bereits vergeben.')
        source = {**dict(source), 'patch': json.loads(source['patch']), 'sources': json.loads(source['sources'])}
        incoming = reviewable_proposal_candidate(source, None)
        current = db.execute('SELECT research,version FROM jobs WHERE id=?', (target,)).fetchone()
        if not current or current['version'] != version:
            raise IntakeConflict('Die bestehende Stelle hat sich geändert. Bitte neu vergleichen.')
        previous = json.loads(current['research'])
        if not duplicate_reasons(incoming, previous):
            raise ValueError('Die bestehende Stelle gehört nicht zu den möglichen Dubletten.')
        if db.execute("SELECT 1 FROM proposals WHERE state='pending' AND job_id=?", (target,)).fetchone():
            raise IntakeConflict('Für diese Stelle liegt bereits ein offener Vorschlag vor. Prüfe ihn zuerst.')
        options = update_options(incoming, previous)
        if set(fields) - options.keys():
            raise ValueError('Nur angezeigte neue Rechercheangaben dürfen ausgewählt werden.')
        patch = {key: incoming[key] for group in fields for key in options[group]}
        entry = {'id': target, 'base_version': version, 'research': patch,
                 'sources': source['sources'], 'rationale': source['rationale']}
        validate_proposal_document({'schema_version': 1, 'proposals': [entry]})
        entry['research'] = proposal_effective_patch(patch, entry['sources'], previous)
        update, = insert_proposals(db, [entry])['proposal_ids']
        db.execute("UPDATE proposals SET state='rejected',resolved_at=? WHERE id=?", (now(), pid))
        log(db, 'proposal_as_update', target, dump({'original': pid, 'update': update}))
    return {'original_id': pid, 'proposal_id': update, 'job_id': target,
            'base_version': version, 'state': 'pending'}


def resolve(db, pid, accept, confirmed_duplicates=None, *, confirmed_versions=None, with_receipt=False):
    if type(pid) is not int or type(accept) is not bool:
        raise ValueError('Ungültige Entscheidung')
    with db:
        db.execute('BEGIN IMMEDIATE')
        p = db.execute("SELECT * FROM proposals WHERE id=? AND state='pending'",(pid,)).fetchone()
        if not p:
            raise ValueError('Vorschlag ist nicht mehr offen')
        detail = {'proposal_id': pid, 'duplicate_ids_explicitly_confirmed': []}
        if accept:
            current = db.execute('SELECT * FROM jobs WHERE id=?',(p['job_id'],)).fetchone()
            patch = json.loads(p['patch'])
            candidate = reviewable_proposal_candidate(
                {**dict(p),'patch':patch,'sources':json.loads(p['sources'])},
                current,
            )
            detail['duplicate_ids_explicitly_confirmed'] = check_duplicates(
                duplicate_matches(db, candidate, p['job_id']), confirmed_duplicates, confirmed_versions)
            if current:
                # The stored patch already preserves previous evidence in its text.
                browser_integer(current['version'] + 1)
                prior = json.loads(current['research'])
                detail['base_version'] = current['version']
                detail['before'] = {key: prior.get(key, '') for key, value in patch.items()
                                    if key != 'evidence' and prior.get(key, '') != value}
                db.execute('UPDATE jobs SET research=?,version=version+1,updated_at=? WHERE id=?',(dump(candidate),now(),p['job_id']))
            else:
                merged = {k:candidate.get(k,'') for k in RESEARCH}
                db.execute('INSERT INTO jobs(id,research,updated_at) VALUES (?,?,?)',(p['job_id'],dump(merged),now()))
                db.execute('INSERT INTO personal(job_id,payload,updated_at) VALUES (?,?,?)',(p['job_id'],dump({k:'' for k in PERSONAL}),now()))
        state = 'accepted' if accept else 'rejected'
        db.execute('UPDATE proposals SET state=?,resolved_at=? WHERE id=?',(state,now(),pid))
        log(db,'proposal_'+state,p['job_id'],dump(detail))
    result = {'state': state}
    if with_receipt:
        result.update(proposal_id=pid, job_id=p['job_id'], base_version=p['base_version'])
        if accept:
            result['research_version'] = p['base_version'] + 1
    return result

def snippet_fields(title, body):
    if not isinstance(title,str) or not title.strip() or len(title)>120 or '\x00' in title:
        raise ValueError('Bausteintitel braucht 1–120 Zeichen')
    if not isinstance(body,str) or not body.strip() or len(body)>10000 or '\x00' in body:
        raise ValueError('Bausteintext braucht 1–10000 Zeichen')
    return title.strip(),body

def snippets(db):
    return [dict(row) for row in db.execute('SELECT * FROM snippets ORDER BY title COLLATE NOCASE,id')]

def save_snippet(db, document):
    if not isinstance(document,dict) or set(document)!={'id','title','body','version'}:
        raise ValueError('Baustein benötigt id, title, body, version')
    title,body=snippet_fields(document['title'],document['body'])
    rid=document['id'];version=document['version']
    if type(version) is not int or not 0 <= version < 2**63 or (rid is None and version!=0):
        raise ValueError('Ungültige Bausteinversion')
    if rid is not None: valid_id(rid)
    with db:
        db.execute('BEGIN IMMEDIATE')
        if version==0:
            # A client may reserve a random ID before its first POST. A missing
            # reply can then be checked by ID without matching private text.
            if rid is None: rid='TEXT-'+secrets.token_hex(8).upper()
            if not re.fullmatch(r'TEXT-[A-F0-9]{16}',rid):
                raise ValueError('Ungültige ID für neuen Textbaustein')
            if db.execute('SELECT 1 FROM snippets WHERE id=?',(rid,)).fetchone():
                raise WriteConflict('Die Baustein-ID ist bereits belegt. Bitte den gespeicherten Stand prüfen.')
            version=1
            db.execute('INSERT INTO snippets(id,title,body,updated_at) VALUES (?,?,?,?)',(rid,title,body,now()))
        else:
            cursor=db.execute('UPDATE snippets SET title=?,body=?,version=version+1,updated_at=? WHERE id=? AND version=?',(title,body,now(),rid,version))
            if cursor.rowcount != 1:
                raise WriteConflict('Baustein zwischenzeitlich geändert. Bitte den gespeicherten Stand prüfen.')
            version = browser_integer(version + 1)
        log(db,'snippet_saved',detail=dump({'snippet_id':rid,'version':version}))
    return {'id':rid,'title':title,'body':body,'version':version}

def export_csv(db):
    buf = io.StringIO(newline='')
    writer = csv.DictWriter(buf, fieldnames=FIELDS)
    writer.writeheader()
    for job in jobs(db):
        row = {'id':job['id'],**job['research'],**job['personal']}
        writer.writerow({k:("'"+v if v and v[0] in '=+-@\t\r' else v) for k,v in row.items() if k in FIELDS})
    return ('\ufeff'+buf.getvalue()).encode('utf-8')

def write_new_export(target, data):
    """Publish complete bytes privately, never overwriting even a racing target."""
    target=Path(target);temporary=None
    try:
        with tempfile.NamedTemporaryFile(prefix='.export-',dir=target.parent,delete=False) as output:
            temporary=Path(output.name)
            output.write(data)
        os.link(temporary,target)
    finally:
        if temporary is not None:temporary.unlink(missing_ok=True)

def backup(db, target):
    target = Path(target)
    # Publish only a completed copy; a racing destination always wins unchanged.
    # A same-directory hard link is atomic and never replaces an existing path.
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(prefix='.backup-',suffix='.sqlite3',
                                         dir=target.parent,delete=False) as output:
            temporary = Path(output.name)  # Created privately (0600).
        dest = sqlite3.connect(temporary)
        try:
            db.backup(dest)
        finally:
            dest.close()
        os.link(temporary,target)  # Fail closed if hard links are unsupported.
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return str(target)

def validate_backup_payloads(source):
    """Reject unreadable application data without interpreting research claims or changing bytes."""
    def payload(raw, label):
        try:
            if not isinstance(raw,str):
                raise ValueError()
            return strict_json(raw)
        except (ValueError,TypeError,RecursionError):
            raise ValueError('Sicherung: unlesbare JSON-Nutzdaten in '+label)
    try:
        # Audit text can be historical free text. Only its sequence is used
        # for new save receipts and must stay exact in the browser.
        latest = source.execute('SELECT MAX(id) FROM audit').fetchone()[0]
        if latest is not None:
            browser_integer(latest)
        for rid,raw,v in source.execute('SELECT id,research,version FROM jobs'):
            valid_id(rid);browser_integer(v)
            validate_research_record(payload(raw,'jobs.research'))
        for rid,raw,v in source.execute('SELECT job_id,payload,version FROM personal'):
            valid_id(rid);browser_integer(v)
            validate_personal_record(payload(raw, 'personal.payload'))
        for pid,rid,v,raw_patch,raw_sources,rationale,state,created,resolved in source.execute('SELECT id,job_id,base_version,patch,sources,rationale,state,created_at,resolved_at FROM proposals'):
            browser_integer(pid);valid_id(rid);browser_integer(v,0)
            if not isinstance(created,str) or (resolved is not None and not isinstance(resolved,str)):
                raise ValueError('Sicherung: ungültige Vorschlagsmetadaten')
            patch=proposal_patch(payload(raw_patch,'proposals.patch'),v,historical=True)
            sources=payload(raw_sources,'proposals.sources')
            if not patch or state not in ('pending','accepted','rejected') or not isinstance(rationale,str) or not 1<=len(rationale)<=10000:
                raise ValueError('Sicherung: ungültiger Vorschlag')
            if not isinstance(sources,list) or not 1<=len(sources)<=20:
                raise ValueError('Sicherung: ungültige Vorschlagsquellen')
            for item in sources:
                if not isinstance(item,dict) or set(item)!={'url','checked_at','note'} or not valid_url(item['url']) or not isinstance(item['note'],str) or not 1<=len(item['note'])<=10000:
                    raise ValueError('Sicherung: ungültige Vorschlagsquelle')
                checked=item['checked_at']
                if not isinstance(checked,str):
                    raise ValueError('Sicherung: ungültiges Quellen-Prüfdatum')
                datetime.strptime(checked,'%Y-%m-%d')  # Match import parsing; do not reinterpret historical checks against today.
            validate_deadline_patch(patch, sources, historical=True)
        if source.execute('PRAGMA user_version').fetchone()[0] == 2:
            for rid,title,body,v,updated in source.execute('SELECT * FROM snippets'):
                valid_id(rid);snippet_fields(title,body);browser_integer(v)
                if not isinstance(updated,str):raise ValueError('Ungültige Bausteinmetadaten')
        for iid,imported,name,sha,count,added,updated in source.execute('SELECT id,imported_at,source_name,sha256,row_count,added,updated FROM imports'):
            browser_integer(iid)
            if any(not isinstance(value,str) for value in (imported,name,sha)):
                raise ValueError('Sicherung: ungültige Importmetadaten')
            for value in (count,added,updated):browser_integer(value,0)
    except (ValueError,TypeError,RecursionError) as exc:
        # No payload or personal text in the error response.
        raise ValueError('Sicherung enthält unlesbare, unvollständige oder unzulässige Nutzdaten. Keine Kopie erstellt; Originaldatei unverändert.') from exc

def validate_backup(path):
    source = None
    try:
        source = sqlite3.connect(Path(path).resolve().as_uri()+'?mode=ro',uri=True)
        version=source.execute('PRAGMA user_version').fetchone()[0]
        if version not in (1,2) or source.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
            raise ValueError('Keine intakte Cockpit-v1/v2-Sicherung')
        actual = dict(source.execute("SELECT name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'"))
        if actual != (SCHEMA_V1 if version==1 else SCHEMA) or source.execute('PRAGMA foreign_key_check').fetchall():
            raise ValueError('Sicherung hat ein unerwartetes Schema')
        if source.execute('SELECT COUNT(*) FROM jobs').fetchone()[0] != source.execute('SELECT COUNT(*) FROM personal').fetchone()[0]:
            raise ValueError('Sicherung unvollständig')
        validate_backup_payloads(source)
        return source
    except sqlite3.Error:
        if source is not None: source.close()
        # SQLite can quote attacker-controlled schema text in its diagnostic.
        raise ValueError('Sicherung ist keine lesbare, intakte Cockpit-Datenbank. Keine Kopie erstellt.') from None
    except Exception:
        if source is not None: source.close()
        raise

def inspect_database(path):
    """Content-free, read-only pre-start inspection of an existing database."""
    db=validate_backup(path)
    try:
        db.execute('BEGIN')
        schema=db.execute('PRAGMA user_version').fetchone()[0]
        tables=SCHEMA_V1 if schema==1 else SCHEMA
        return {'kind':'database_inspection','read_only':True,'schema_version':schema,
                'migration_required_for_editing':schema==1,
                'counts':{table:db.execute('SELECT COUNT(*) FROM '+table).fetchone()[0] for table in tables},
                'notice':'Struktur und lesbare Nutzdaten geprüft, keine Aktualitäts- oder Quellenprüfung. Keine Migration; keine Stellen- oder persönlichen Texte ausgegeben.'}
    finally:db.close()

def restore(source_path, destination):
    # Restore is deliberately offline, to a NEW file, never overwriting a live DB.
    source = validate_backup(source_path)
    try:
        return backup(source,destination)
    finally:
        source.close()


def calendar_start_command(command, *settings):
    """Keep the current calendar when activating an inactive copy elsewhere."""
    zone = calendar_timezone()
    if zone != DEFAULT_TIMEZONE:
        settings = (*settings, 'JOBCOCKPIT_TIMEZONE=' + zone)
    return shlex.join(['env', *settings, *command] if settings else command)


def restore_uploaded_copy(db, document):
    """Validate an uploaded local backup and create a new, inactive sibling copy."""
    if not isinstance(document,dict) or set(document) != {'sqlite_base64'} or not isinstance(document['sqlite_base64'],str):
        raise ValueError('Sicherung benötigt sqlite_base64 als Text')
    encoded=document['sqlite_base64']
    if len(encoded)>4*((MAX_RESTORE_BYTES+2)//3):
        raise ValueError('Sicherung maximal 10 MB; größere Dateien über die CLI wiederherstellen')
    try:
        raw=base64.b64decode(encoded,validate=True)
    except (ValueError,binascii.Error):
        raise ValueError('Ungültige Sicherungskodierung')
    if not 0<len(raw)<=MAX_RESTORE_BYTES or not raw.startswith(b'SQLite format 3\x00'):
        raise ValueError('Keine SQLite-Sicherung oder größer als 10 MB')
    active=Path(db.execute('PRAGMA database_list').fetchone()[2])
    if not active.is_file():
        raise ValueError('Wiederherstellung benötigt einen dateibasierten Arbeitsbestand')
    directory=active.resolve().parent
    # Temporary source is private and always removed. Never accept a destination from the client.
    source_path=None
    try:
        with tempfile.NamedTemporaryFile(prefix='.restore-check-',suffix='.sqlite3',dir=directory,delete=False) as source_file:
            source_path=Path(source_file.name)
            source_file.write(raw)
        checked=validate_backup(source_path)
        try:
            tables=SCHEMA_V1 if checked.execute('PRAGMA user_version').fetchone()[0]==1 else SCHEMA
            counts={table:checked.execute('SELECT COUNT(*) FROM '+table).fetchone()[0] for table in tables}
            target=directory/('restored-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S')+'-'+secrets.token_hex(6)+'.sqlite3')
            backup(checked,target)
        finally:
            checked.close()
    finally:
        if source_path is not None:
            source_path.unlink(missing_ok=True)
    return {'path':str(target),'filename':target.name,'counts':counts,'active_unchanged':True}


def restore_handoff(copy, port, container):
    """Describe the explicit switch in the environment that created this copy."""
    database = [str(ROOT/'cockpit.py'), '--db', copy['path']]
    if container:
        inspect = ['docker', 'compose', 'exec', 'app', 'python3', *database, 'inspect-db']
        start = calendar_start_command(
            ['docker', 'compose', 'up', '-d', 'app'],
            'JOBCOCKPIT_DB=' + copy['filename'], 'JOBCOCKPIT_DB_MODE=existing', f'JOBCOCKPIT_PORT={port}')
    else:
        # A shell's python3 can be different from the interpreter that opened
        # the original, in particular when the user has a virtual environment.
        native = [sys.executable or 'python3', '-B', *database]
        inspect = [*native, 'inspect-db']
        start = calendar_start_command([*native, 'serve', '--mode', 'existing', '--port', str(port)])
    return {**copy, 'start_mode': 'container' if container else 'native',
            'start_command': start, 'inspect_command': shlex.join(inspect),
            'start_url': f'http://127.0.0.1:{port}/'}

def workspace_file_key(path):
    """Local bookmark scope. Replacing a file should retire its old links."""
    stat = path.stat()
    identity = [str(path), stat.st_dev, stat.st_ino, getattr(stat, 'st_birthtime', None)]
    return hashlib.sha256(dump(identity).encode()).hexdigest()[:32]


def describe_workspace(db):
    path = Path(db.execute('PRAGMA database_list').fetchone()[2]).resolve()
    return {'name': path.name, 'path': str(path), 'file_key': workspace_file_key(path)}


class HTTPServer(BaseHTTPServer):
    # Let two tabs queue their page assets while a request owns the SQLite connection.
    # Keep processing serial, including the version checks and writes.
    request_queue_size = max(BaseHTTPServer.request_queue_size, 2 * len(STATIC_FILES))

    def serve_forever(self, poll_interval=None):
        """Handle one request after another, but never wait for a silent connection.

        Browsers open spare connections and use them later or never. The standard
        loop reads each one in turn, so a spare one held up every other request.
        An interrupt ends this loop. The inherited shutdown() does not reach it.
        """
        # A connection can be gone again before it is accepted. Do not wait for the next.
        self.socket.setblocking(False)
        with selectors.DefaultSelector() as connections:
            connections.register(self, selectors.EVENT_READ)
            try:
                while True:
                    silent = [key for key in connections.get_map().values() if key.data]
                    limit = min((key.data[1] for key in silent), default=None)
                    ready = [key for key, _ in connections.select(
                        None if limit is None else max(0, limit - time.monotonic()))]
                    now = time.monotonic()
                    for key in silent:
                        if key not in ready and key.data[1] <= now:
                            connections.unregister(key.fileobj)
                            self.shutdown_request(key.fileobj)
                    for key in ready:
                        if key.fileobj is self:
                            try:
                                connection, address = self.get_request()
                            except OSError:
                                # Too many open files keep the listener readable. Do not spin.
                                time.sleep(.05)
                                continue
                            until = time.monotonic() + self.RequestHandlerClass.timeout
                            connections.register(connection, selectors.EVENT_READ, (address, until))
                        else:
                            connections.unregister(key.fileobj)
                            self.answer(key.fileobj, key.data[0])
            finally:
                for key in list(connections.get_map().values()):
                    if key.data:
                        self.shutdown_request(key.fileobj)

    def answer(self, connection, address):
        try:
            self.process_request(connection, address)
        except Exception:
            self.handle_error(connection, address)
            self.shutdown_request(connection)
        except BaseException:
            self.shutdown_request(connection)
            raise


class Handler(BaseHTTPRequestHandler):
    # Browser preconnections must not hold this single-writer server indefinitely.
    timeout = 5

    def log_request(self, code='-', size='-'):
        # The request line may contain personal data even outside the query.
        method = getattr(self, 'command', None)
        print(method if method in ('GET', 'POST') else '-', int(code) if isinstance(code, int) else '-', file=sys.stderr)

    def log_message(self, fmt, *args):
        # The default error/timeout diagnostics may also include raw input.
        print('HTTP-Anfrage unterbrochen.', file=sys.stderr)

    def send(self, status, payload, content_type='application/json; charset=utf-8', attachment=None):
        body = dump(payload).encode() if content_type.startswith('application/json') else payload
        self.send_response(status)
        self.send_header('Content-Type',content_type)
        self.send_header('Content-Length',str(len(body)))
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        self.send_header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
        if attachment:
            self.send_header('Content-Disposition',f'attachment; filename="{attachment}"')
            if self.valid_session():
                self.send_header('X-Cockpit-Download', 'session-checked')
        self.end_headers()
        self.wfile.write(body)

    def host_ok(self):
        return self.headers.get_all('Host') == [self.server.expected_host]

    def local_request(self, *, write=False):
        # A browser on another local port is also a different origin.
        # Some clients omit fetch metadata. Writes always need an Origin.
        site = self.headers.get_all('Sec-Fetch-Site')
        origin = self.headers.get_all('Origin')
        return (site in (None, ['same-origin']) and
                (origin == ['http://' + self.server.expected_host] or (not write and origin is None)))

    def valid_session(self):
        tokens = self.headers.get_all('X-Cockpit-Token', [])
        return (len(tokens) == 1 and tokens[0].isascii() and
                secrets.compare_digest(tokens[0], self.server.token))

    def workspace_available(self):
        # A renamed/replaced SQLite file may leave the original connection
        # usable while the displayed path points to a different database.
        original = getattr(self.server, 'active_database', None)
        if original is None:
            return True
        try:
            if workspace_file_key(Path(original['path'])) == original['file_key']:
                return True
        except OSError:
            pass
        self.send(409, {'file_changed': True, 'error': 'Arbeitsdatei nicht mehr eindeutig. Server und Datei prüfen.'})
        return False

    def do_GET(self):
        try:
            return self.read_request()
        except (ValueError, sqlite3.Error):
            # Never serve partial state or a truncated CSV as a successful read.
            return self.send(503, {'error': 'Arbeitsbestand unvollständig oder nicht lesbar. Bitte Arbeitsdatei prüfen.'})

    def read_request(self):
        if not self.host_ok():
            # Docker Desktop opens the localhost landing URL. Check the original
            # target because BaseHTTPRequestHandler normalizes leading slashes.
            if (self.server.container_listener and self.requestline.split()[1] == '/' and
                    self.headers.get_all('Host') == [f'localhost:{self.server.server_port}']):
                self.send_response(302)
                self.send_header('Location', f'http://{self.server.expected_host}/')
                self.send_header('Cache-Control', 'no-store')
                self.send_header('Referrer-Policy', 'no-referrer')
                self.send_header('Content-Length', '0')
                self.end_headers()
                return
            return self.send(403,{'error':'Nur der lokale Host ist erlaubt'})
        route = urlsplit(self.path).path
        if route.startswith('/api/'):
            if not self.local_request():
                return self.send(403, {'error': 'Nur über die lokale Oberfläche abrufen.'})
            if not self.workspace_available():
                return
        if route in ('/api/backup', '/api/export.csv', '/api/research-context'):
            # A stale tab can refer to a different file on the same port.
            if not self.valid_session():
                return self.send(403, {'error': 'Sitzung abgelaufen. Arbeitsdatei erneut prüfen.'})
        if route == '/api/calendar':
            return self.send(200, calendar_state())
        if route == '/api/state':
            snapshot = workspace_snapshot(self.server.db)
            active = getattr(self.server, 'active_database', None) or describe_workspace(self.server.db)
            snapshot.update(calendar_state(), csrf=self.server.token, active_database=active)
            if getattr(self.server, 'temporary_demo', False):
                snapshot['temporary_demo'] = True
            add_catalog_context(snapshot, active)
            if self.server.application_build:
                snapshot['application_build'] = self.server.application_build
            return self.send(200, snapshot)
        if route in EXAMPLE_FILES:
            filename, mime = EXAMPLE_FILES[route]
            try:
                example = (ROOT/filename).read_bytes()
                if route == '/proposal.example.json':
                    example = json.loads(example.decode('utf-8'))
            except (OSError,UnicodeError,json.JSONDecodeError):
                return self.send(503,{'error':'Die Beispielvorlage ist derzeit nicht verfügbar. Bitte die lokale Installation prüfen.'})
            return self.send(200,example,mime,attachment=Path(filename).name)
        if route == '/api/research-context':
            try:
                query = parse_qs(urlsplit(self.path).query,keep_blank_values=True)
                if set(query) != {'id'} or len(query['id']) != 1:
                    raise ValueError('Genau eine Stellen-ID angeben')
                rid = valid_id(query['id'][0])
                context = export_research(self.server.db,[rid])
            except ValueError as exc:
                return self.send(400,{'error':str(exc)})
            return self.send(200,context,attachment='recherche-'+rid+'.json')
        if route == '/api/export.csv':
            return self.send(200,export_csv(self.server.db),'text/csv; charset=utf-8','jobs-export.csv')
        if route == '/api/backup':
            # SQLite serialization is a consistent snapshot of this single-threaded connection.
            return self.send(200,self.server.db.serialize(),'application/octet-stream','cockpit-backup.sqlite3')
        if route in STATIC_FILES:
            filename, mime = STATIC_FILES[route]
            return self.send(200,(ROOT/filename).read_bytes(),mime)
        return self.send(404,{'error':'Nicht gefunden'})

    def do_POST(self):
        if not self.host_ok() or not self.local_request(write=True) or not self.valid_session():
            return self.send(403,{'error':'Nur lokale Oberfläche mit gültigem Sitzungstoken erlaubt'})
        if self.headers.get_all('Content-Type') != ['application/json']:
            return self.send(415,{'error':'JSON erforderlich'})
        try:
            lengths = self.headers.get_all('Content-Length', [])
            if ('Transfer-Encoding' in self.headers or len(lengths) != 1
                    or not re.fullmatch(r'[0-9]{1,8}', lengths[0])):
                raise ValueError('Eindeutige Größe erforderlich')
            length = int(lengths[0])
            if not 0 < length <= MAX_BYTES:
                raise ValueError('Ungültige Größe, maximal 20 MB')
            raw = self.rfile.read(length)
            if len(raw) != length:
                raise ValueError('Unvollständige Anfrage')
            body = strict_json(raw)
            if not self.workspace_available():
                return
            route = urlsplit(self.path).path
            if route == '/api/snippets':
                result = save_snippet(self.server.db,body)
            elif route == '/api/restore-copy':
                if getattr(self.server, 'temporary_demo', False):
                    raise ValueError('Die temporäre Demo kann keine Sicherung wiederherstellen.')
                copy = restore_uploaded_copy(self.server.db,body)
                result = restore_handoff(copy, self.server.server_address[1], self.server.container_listener)
            elif route == '/api/manual':
                result = create_manual(self.server.db,body['fields'],body.get('confirmed_duplicates'),
                                       body.get('confirmed_versions'), local_id=body.get('local_id'),
                                       language=body.get('language', 'de'))
            elif route == '/api/correct-research':
                result = correct_research(self.server.db,body['id'],body['version'],body['patch'],body['reason'],
                                          body.get('confirmed_duplicates'),body.get('review'),
                                          confirmed_versions=body.get('confirmed_versions'),edit_id=body.get('edit_id'),
                                          language=body.get('language', 'de'))
            elif route == '/api/personal':
                if not isinstance(body, dict) or set(body) - {'id', 'version', 'personal', 'cover_letter_draft', 'favorite', 'plan_day'}:
                    raise ValueError('Unbekannte persönliche Eingabe')
                # Relative actions such as “tomorrow” and a dated completion
                # note must still mean the day the person saw in the dialog.
                if 'plan_day' in body and body['plan_day'] != calendar_today().isoformat():
                    return self.send(400, {'error': 'Der Kalendertag hat gewechselt. Bitte „Heute“ aktualisieren und den Plan erneut prüfen.',
                                           **calendar_state()})
                result = save_personal(self.server.db,body['id'],body['personal'],body['version'],body.get('cover_letter_draft'),body.get('favorite'))
            elif route == '/api/selection':
                result = save_selection(self.server.db, body)
            elif route == '/api/intake/preview':
                result = intake_preview(self.server.db,body)
            elif route == '/api/intake/stage':
                result = intake_stage(self.server.db,body)
            elif route == '/api/proposals':
                result = stage(self.server.db,body)
            elif route == '/api/proposal-as-update':
                result = propose_as_update(self.server.db, body)
            elif route == '/api/resolve':
                result = resolve(self.server.db,body['id'],body['accept'],body.get('confirmed_duplicates'),
                                 confirmed_versions=body.get('confirmed_versions'), with_receipt=True)
            else:
                return self.send(404,{'error':'Nicht gefunden'})
            return self.send(200,result)
        except DuplicateWarning as exc:
            return self.send(409,{'error':str(exc),'duplicates':exc.matches})
        except FutureCheckDate as exc:
            return self.send(400,{'error':str(exc), **exc.calendar})
        except WriteConflict as exc:
            return self.send(409,{'error':str(exc)})
        except sqlite3.Error:
            return self.send(400,{'error':'Datenbankvorgang fehlgeschlagen. Keine internen Daten angezeigt.'})
        except (ValueError,KeyError,TypeError,OSError) as exc:
            return self.send(400,{'error':str(exc)})


def serve_local(path, port, *, container_listener=False, mode='auto'):
    # A failed port check/bind must not create or migrate a working database.
    if not 1024 <= port <= 65535:
        raise ValueError('Port muss 1024–65535 sein')
    calendar_today()  # A broken calendar must not initialize or migrate a workspace.
    # Bridge containers need this explicit opt-in; browser authority stays loopback.
    listen_host = '0.0.0.0' if container_listener else '127.0.0.1'
    server = HTTPServer((listen_host,port),Handler)
    db = None
    try:
        try:
            server.application_build = application_build(ROOT)
        except OSError:
            # A missing optional asset must not prevent access to the working database.
            server.application_build = None
        db = connect(path, mode=mode)
        init(db)
        server.db=db; server.token=secrets.token_urlsafe(32)
        server.active_database = describe_workspace(db)
        server.container_listener = container_listener
        server.expected_host=f'127.0.0.1:{port}'
        listener = 'Container; Host-Port nur an 127.0.0.1 veröffentlichen' if container_listener else 'nur lokal'
        print(f'Jobcockpit {listener}: http://{server.expected_host}',flush=True)
        try: server.serve_forever()
        except KeyboardInterrupt: pass
    finally:
        try:
            if db is not None: db.close()
        finally: server.server_close()

def command_parser():
    parser = argparse.ArgumentParser(description=__doc__, epilog=(
        'JOBCOCKPIT_TIMEZONE legt den Kalendertag für die Oberfläche und die Quellenprüfung fest. '
        'Standard ist Europe/Berlin. UTC funktioniert auch ohne installierte Zeitzonendaten.'))
    parser.add_argument('--db', type=Path, required=True,
                        help='Datenbank bewusst wählen (bei restore das neue Ziel)')
    commands = parser.add_subparsers(dest='command', title='Befehle', metavar='BEFEHL', required=True)

    serve = commands.add_parser('serve', help='Lokale Oberfläche öffnen')
    serve.add_argument('--port', type=int, default=8765, help='Lokaler Port (Standard 8765)')
    serve.add_argument('--mode', choices=('new', 'existing', 'auto'), default='auto',
                       help='new reserviert einen neuen Namen, existing verlangt eine Arbeitsdatei, auto erlaubt beides')
    serve.add_argument('--container-listener', action='store_true',
                       help='Nur im Bridge-Container auf 0.0.0.0 lauschen. Host-Port an 127.0.0.1 binden.')
    commands.add_parser('inspect-db', help='Schema und Anzahl der Einträge ohne Änderung prüfen')
    commands.add_parser('backup', help='SQLite-Sicherung als neue Datei anlegen').add_argument('destination', type=Path)
    commands.add_parser('restore', help='Sicherung als neue, inaktive Kopie wiederherstellen').add_argument('source', type=Path)

    research = commands.add_parser('export-research', help='Recherche für Vorschläge exportieren')
    research.add_argument('destination', type=Path)
    research.add_argument('--id', action='append', dest='selected_ids',
                          help='Nur diese exakte Stellen-ID exportieren. Wiederholbar, ohne Option alle Stellen.')
    check = commands.add_parser('check-proposal', help='JSON-Vorschläge ohne Änderung prüfen')
    check.add_argument('json', type=Path)
    stage = commands.add_parser('stage', help='JSON-Vorschläge zur Entscheidung vormerken')
    stage.add_argument('json', type=Path)

    commands.add_parser('export-json', help='Stellen mit persönlichen Daten auf stdout ausgeben')
    export = commands.add_parser('export-csv', help='Bestand mit persönlichen Daten als CSV exportieren')
    export.add_argument('destination', type=Path)
    inventory = commands.add_parser('import-csv', help='Bestand mit 26 Spalten importieren')
    inventory.add_argument('csv', type=Path)
    decision = inventory.add_mutually_exclusive_group()
    decision.add_argument('--preview', action='store_true', help='Konflikte ohne Dateianlage oder Migration prüfen')
    decision.add_argument('--accept-preview', metavar='TOKEN', help='Genau die geprüfte Vorschau übernehmen')
    decision.add_argument('--keep-existing', action='store_true', help='Nur neue IDs importieren')

    preview = commands.add_parser('preview-viewer-favorites', help='Frühere Markierungen mit dem Bestand vergleichen')
    preview.add_argument('json', type=Path)
    copy = commands.add_parser('copy-viewer-favorites', help='Markierungen in eine neue Arbeitskopie übernehmen')
    copy.add_argument('json', type=Path)
    copy.add_argument('destination', type=Path)
    return parser


def read_cli_input(path):
    """Bound immutable input before opening a database for a check, stage or import."""
    with path.open('rb') as source:
        raw = source.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError('Datei zu groß, maximal 20 MB')
    return raw


def import_csv_file(args):
    """Preview and reject conflicts before a writable connection can create or chmod a file."""
    data = read_cli_input(args.csv)
    rows = parse_csv(data)
    if args.db.exists():
        with closing(validate_backup(args.db)) as reader:
            reader.execute('BEGIN')
            preview = csv_import_preview(reader, data, rows, target_path=args.db)
    else:
        preview = csv_import_preview(None, data, rows, target_path=args.db)

    if preview['ignored_personal_rows']:
        print('Vorschau · Abweichende persönliche Angaben werden für bestehende Stellen ignoriert. '
              f'Betroffene Zeilen: {preview["ignored_personal_rows"]}.', file=sys.stderr)
    if args.preview:
        return preview
    counts = csv_import_counts(preview, accept_preview=args.accept_preview, keep_existing=args.keep_existing)
    if not (counts['added'] or counts['updated']):
        return counts
    with closing(connect(args.db)) as db:
        return import_csv(db, data, args.csv.name, accept_preview=args.accept_preview,
                          keep_existing=args.keep_existing)


def main():
    parser = command_parser()
    args = parser.parse_args()
    os.umask(0o077)
    if args.command == 'serve':
        serve_local(args.db, args.port, container_listener=args.container_listener, mode=args.mode)
    elif args.command == 'inspect-db':
        print(dump(inspect_database(args.db)))
    elif args.command == 'backup':
        with closing(validate_backup(args.db)) as db:
            print(backup(db, args.destination))
    elif args.command == 'restore':
        print(restore(args.source, args.db))
    elif args.command == 'export-research':
        with closing(validate_backup(args.db)) as db:
            document = export_research(db, args.selected_ids)
            write_new_export(args.destination, (dump(document) + '\n').encode('utf-8'))
            print(str(args.destination))
    elif args.command == 'check-proposal':
        document = strict_json(read_cli_input(args.json))
        validate_proposal_document(document)
        with closing(validate_backup(args.db)) as db:
            db.row_factory = sqlite3.Row
            db.execute('BEGIN')  # One consistent read snapshot, no write lock or migration.
            result = check_proposal(db, document)
            print(dump(result))
        if not result['ready_to_stage']:
            raise SystemExit(2)
    elif args.command == 'stage':
        print(dump(stage_file(args.db, strict_json(read_cli_input(args.json)))))
    elif args.command in ('export-json', 'export-csv'):
        with closing(validate_backup(args.db)) as db:
            db.row_factory = sqlite3.Row
            if args.command == 'export-json':
                print(dump({'schema_version': 1, 'exported_at': now(), 'jobs': jobs(db)}))
            else:
                write_new_export(args.destination, export_csv(db))
    elif args.command == 'import-csv':
        print(dump(import_csv_file(args)))
    elif args.command in ('preview-viewer-favorites', 'copy-viewer-favorites'):
        with args.json.open('rb') as source:
            raw = source.read(1024 * 1024 + 1)
        if args.command == 'copy-viewer-favorites':
            print(dump(copy_viewer_favorites(args.db, args.destination, raw)))
        else:
            ids = viewer_favorite_ids(raw)
            with closing(validate_backup(args.db)) as db:
                print(dump(preview_viewer_favorites(db, ids)))
    else:
        parser.error('Unbekannter Befehl')


if __name__ == '__main__':
    # Keep JSON, diagnostics and post-write receipts readable when stdout is
    # redirected through a shell that uses a narrower character set.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(encoding='utf-8', errors='backslashreplace')
    try: main()
    except CSVImportConflict as exc:
        print(dump(exc.preview))
        print('Konflikt oder veraltete Vorschau: nichts importiert. Recherche prüfen; dann --accept-preview TOKEN oder --keep-existing verwenden.',file=sys.stderr)
        sys.exit(2)
    except (ValueError,OSError,sqlite3.Error,csv.Error) as exc:
        sys.exit('Fehler: '+str(exc))
