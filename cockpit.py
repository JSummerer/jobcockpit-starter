#!/usr/bin/env python3
"""Local, single-user job cockpit. Python standard library only; no outbound networking."""
import argparse
import base64
import binascii
import tempfile
import shlex
import csv
import hashlib
import hmac
import io
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import sys
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlsplit

from job_fields import (
    CORRECTION_FIELDS, CSV_RESEARCH, DEADLINE, FIELDS, INTAKE_CSV_REQUIRED, INTAKE_CSV_RESEARCH,
    MANUAL_FIELDS, MANUAL_OPTIONAL_RESEARCH, PERSONAL, RESEARCH, SHAREABLE_RESEARCH,
    catalog_metadata, personal_selection, proposal_effective_patch, proposal_patch, selection_changes,
    shareable_research, strings, valid_calendar_day, valid_id, valid_proposal_source_url,
    valid_url, validate_deadline_patch, validate_personal_record,
)

ROOT = Path(__file__).resolve().parent
STATIC_FILES = {
    '/': ('static/index.html', 'text/html; charset=utf-8'),
    '/app.js': ('static/app.js', 'text/javascript; charset=utf-8'),
    '/locale.js': ('static/locale.js', 'text/javascript; charset=utf-8'),
    '/locale-page.js': ('static/locale-page.js', 'text/javascript; charset=utf-8'),
    '/locale-server.js': ('static/locale-server.js', 'text/javascript; charset=utf-8'),
    '/planning.js': ('static/planning.js', 'text/javascript; charset=utf-8'),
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
DEFAULT_DB = ROOT / 'data' / 'cockpit.sqlite3'
MAX_BYTES = 20 * 1024 * 1024
MAX_RESTORE_BYTES = 10 * 1024 * 1024
MAX_INTAKE_BYTES = 1024 * 1024
MAX_PROPOSALS = 100
INTAKE_PREVIEW_KEY = secrets.token_bytes(32)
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
    files = ['cockpit.py', 'job_fields.py', *(name for name, _ in (STATIC_FILES | EXAMPLE_FILES).values())]
    build = hashlib.sha256()
    for name in sorted(files):
        with (root / name).open('rb') as source:
            content_hash = hashlib.file_digest(source, 'sha256').digest()
        build.update(name.encode('ascii') + b'\0' + content_hash)
    return build.hexdigest()[:16]

def today_berlin():
    return datetime.now(ZoneInfo('Europe/Berlin')).date()

def now():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')

def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))

def connect(path=DEFAULT_DB):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    os.chmod(path, 0o600)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA foreign_keys=ON')
    return db

def init(db):
    version = db.execute('PRAGMA user_version').fetchone()[0]
    actual = dict(db.execute("SELECT name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'"))
    if version == 2 and actual == SCHEMA:
        return
    if version == 1 and actual == SCHEMA_V1:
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
    if version != 0 or actual:
        raise ValueError('Unbekannte Datenbankversion oder unerwartetes Schema; keine Änderung')
    with db:
        db.execute('BEGIN IMMEDIATE')
        for statement in SCHEMA.values():
            db.execute(statement)
        db.execute('PRAGMA user_version=2')


def log(db, action, job_id=None, detail=''):
    db.execute('INSERT INTO audit(occurred_at,action,job_id,detail) VALUES (?,?,?,?)', (now(), action, job_id, detail))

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

class CSVImportConflict(ValueError):
    def __init__(self, preview):
        super().__init__('CSV-Konflikte: Vorschau prüfen und explizit entscheiden; nichts importiert')
        self.preview = preview


def csv_import_preview(db, data, rows=None, *, target_path=None):
    """Read-only plan. The token binds approval to input bytes and target research."""
    rows = parse_csv(data) if rows is None else rows
    existing = {} if db is None else {
        r[0]: (r[1], r[2]) for r in db.execute('SELECT id,research,version FROM jobs')}
    conflicts, new_ids, unchanged_ids, snapshot = [], [], [], []
    for row in rows:
        rid = row['id']
        old = existing.get(rid)
        snapshot.append([rid, old])
        if old is None:
            new_ids.append(rid)
            continue
        research = json.loads(old[0])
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
            'conflicts': conflicts, 'personal_existing': 'preserved', 'deadline_existing': 'preserved'}


def import_csv(db, data, source_name='CSV', *, accept_preview=None, keep_existing=False):
    rows = parse_csv(data)  # Validate the complete immutable input before any write.
    if accept_preview is not None and keep_existing:
        raise ValueError('Entweder Vorschau übernehmen oder vorhandene Recherche behalten')
    if db.in_transaction:
        raise ValueError('CSV-Import benötigt eine eigene Transaktion')
    added = updated = unchanged = skipped = 0
    backup_name = None
    with db:
        db.execute('BEGIN IMMEDIATE')  # Recheck and backup with other writers excluded.
        version = db.execute('PRAGMA user_version').fetchone()[0]
        actual = dict(db.execute("SELECT name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'"))
        if not ((version == 0 and not actual) or
                (version == 1 and actual == SCHEMA_V1) or (version == 2 and actual == SCHEMA)):
            raise ValueError('Unbekannte Datenbankversion oder unerwartetes Schema; keine Änderung')
        preview = csv_import_preview(db if actual else None, data, rows,
                                     target_path=db.execute('PRAGMA database_list').fetchone()[2] or None)
        if accept_preview is not None and accept_preview != preview['preview_token']:
            raise CSVImportConflict(preview)  # Even if a conflict disappeared in the meantime.
        if preview['conflicts'] and not (accept_preview or keep_existing):
            raise CSVImportConflict(preview)
        changes = bool(preview['new_ids'] or (preview['conflicts'] and not keep_existing))
        if not changes:
            result = {'rows':len(rows),'added':0,'updated':0,'unchanged':len(preview['unchanged_ids'])}
            if preview['conflicts']:result['skipped'] = len(preview['conflicts'])
            return result  # True no-op: no migration, audit entry or backup.
        existing_count = db.execute('SELECT COUNT(*) FROM jobs').fetchone()[0] if actual else 0
        if existing_count or version == 1:
            dbfile = db.execute('PRAGMA database_list').fetchone()[2]
            if not dbfile:
                raise ValueError('Rechercheändernder CSV-Import benötigt eine dateibasierte Datenbank für die Vorsicherung')
            directory = Path(dbfile).parent / 'backups'
            directory.mkdir(mode=0o700,exist_ok=True)
            os.chmod(directory,0o700)
            target = directory / ('before-import-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S')+'-'+secrets.token_hex(4)+'.sqlite3')
            # Backing up the writing connection here can deadlock. A separate reader
            # sees the committed pre-import state, stable under our RESERVED lock.
            source = sqlite3.connect(Path(dbfile).resolve().as_uri()+'?mode=ro',uri=True)
            try:backup(source,target)
            finally:source.close()
            backup_name = target.name
        if version == 0:
            for statement in SCHEMA.values():db.execute(statement)
            db.execute('PRAGMA user_version=2')
        elif version == 1:
            db.execute(SCHEMA['snippets'])
            db.execute('PRAGMA user_version=2')
        for row in rows:
            rid = row['id']
            research = {k:row[k] for k in CSV_RESEARCH}
            old = db.execute('SELECT research FROM jobs WHERE id=?', (rid,)).fetchone()
            if not old:
                db.execute('INSERT INTO jobs(id,research,updated_at) VALUES (?,?,?)', (rid,dump(research),now()))
                # Initial migration only, not proof these values were written by the user.
                db.execute('INSERT INTO personal(job_id,payload,updated_at) VALUES (?,?,?)', (rid,dump({k:row[k] for k in PERSONAL}),now()))
                added += 1
            elif {k:json.loads(old['research']).get(k,'') for k in CSV_RESEARCH} != research:
                if keep_existing:
                    skipped += 1
                    continue
                db.execute('UPDATE jobs SET research=?,version=version+1,updated_at=? WHERE id=?', (dump({**json.loads(old['research']),**research}),now(),rid))
                updated += 1
            else:
                unchanged += 1
        db.execute('INSERT INTO imports(imported_at,source_name,sha256,row_count,added,updated) VALUES (?,?,?,?,?,?)',
                   (now(),Path(source_name).name,hashlib.sha256(data).hexdigest(),len(rows),added,updated))
        log(db,'csv_import',detail=dump({'rows':len(rows),'added':added,'updated':updated,'unchanged':unchanged,'skipped':skipped,'personal_existing':'preserved','missing_ids':'retained','pre_import_backup':backup_name,'accepted_preview':accept_preview}))
    result = {'rows':len(rows),'added':added,'updated':updated,'unchanged':unchanged}
    if skipped:result['skipped'] = skipped
    if backup_name:result['pre_import_backup'] = backup_name
    return result

def jobs(db):
    rows = db.execute('SELECT j.*, p.payload, p.version AS personal_version '
                      'FROM jobs j JOIN personal p ON p.job_id=j.id ORDER BY j.id')
    result = []
    for row in rows:
        personal = json.loads(row['payload'])
        selection = personal_selection(personal)
        result.append({
            'id': row['id'], 'research': json.loads(row['research']),
            'research_version': row['version'], 'personal_version': row['personal_version'],
            'personal': {key: personal.get(key, '') for key in PERSONAL},
            'cover_letter_draft': personal.get('cover_letter_draft', ''),
            'viewer_favorite': personal.get('viewer_favorite') == 'yes',
            'selection': selection, 'favorite': selection == 'saved',
        })
    return result

def research_fingerprint(rid, version, research):
    """Bind a CSV update to the research the exporter actually shared."""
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
        ids=json.loads(raw)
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
                row=db.execute('SELECT payload FROM personal WHERE job_id=?',(rid,)).fetchone()
                payload=json.loads(row['payload'])
                if payload.get('viewer_favorite')=='yes':continue
                payload['viewer_favorite']='yes'
                db.execute('UPDATE personal SET payload=?,version=version+1,updated_at=? WHERE job_id=?',(dump(payload),now(),rid))
                changed.append(rid)
            log(db,'viewer_favorites_copy',detail=dump({'matched':len(report['matched_ids']),'unmatched_ids':report['unmatched_ids'],'added':len(changed),'source_sha256':hashlib.sha256(raw).hexdigest()}))
        return {**report,'added_ids':changed,'path':str(target),'active_unchanged':True}
    finally:db.close()

class PersonalConflict(ValueError):
    def __init__(self):
        super().__init__('Zwischenzeitlich geändert oder unbekannte ID. Neu laden, bevor du speicherst.')


def update_personal_fields(db, rid, version, changes, action, detail):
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
        personal = json.loads(existing['payload'])
        personal.update(changes)
        db.execute('UPDATE personal SET payload=?,version=version+1,updated_at=? WHERE job_id=?',
                   (dump(personal), now(), rid))
        log(db, action, rid, detail)
    return version + 1


def save_selection(db, body):
    if not isinstance(body, dict) or set(body) != {'id', 'version', 'decision'}:
        raise ValueError('Auswahl benötigt genau ID, persönliche Version und Entscheidung')
    decision = body['decision']
    changes = selection_changes(decision)
    version = update_personal_fields(db, body['id'], body['version'], changes,
                                     'selection_save', 'Persönliche Auswahl gespeichert')
    return {'id': body['id'], 'version': version, 'decision': decision}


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
    version = update_personal_fields(db, rid, version, changes, 'personal_save',
                                     'Persönliche Felder lokal gespeichert')
    return {'version': version}

class DuplicateWarning(ValueError):
    def __init__(self, matches):
        super().__init__('Mögliche Dublette: bestehende Stelle prüfen oder ausdrücklich separat speichern')
        self.matches = matches

def identity_text(text):
    return ' '.join(text.casefold().split())

def identity_url(url):
    if not url:
        return ''
    p = urlsplit(url)
    # Warning only: ignore scheme and trailing slash, preserve path case and query.
    return (p.netloc.casefold(),p.path.rstrip('/'),p.query)

def duplicate_reasons(fields, other):
    reasons=[]
    if fields.get('url') and identity_url(fields['url']) == identity_url(other.get('url','')):
        reasons.append('gleicher Anzeigenlink')
    employer=identity_text(fields.get('employer',''));title=identity_text(fields.get('title',''))
    if employer and title and employer==identity_text(other.get('employer','')) and title==identity_text(other.get('title','')):
        reasons.append('gleicher Arbeitgeber und Titel')
    return reasons

def duplicate_matches(db, fields, exclude_id=None):
    matches=[]
    for row in db.execute('SELECT id,research FROM jobs ORDER BY id'):
        if row['id'] == exclude_id:
            continue
        r=json.loads(row['research']);reasons=duplicate_reasons(fields,r)
        if reasons:
            matches.append({'id':row['id'],'employer':r.get('employer',''),'title':r.get('title',''),'reasons':reasons})
    return matches

def check_duplicates(matches, confirmed_duplicates=None):
    confirmed_duplicates = [] if confirmed_duplicates is None else confirmed_duplicates
    if not isinstance(confirmed_duplicates,list) or any(not isinstance(x,str) for x in confirmed_duplicates) or len(set(confirmed_duplicates)) != len(confirmed_duplicates):
        raise ValueError('Ungültige Dublettenbestätigung')
    ids=sorted(x['id'] for x in matches)
    if ids != sorted(confirmed_duplicates):
        if matches: raise DuplicateWarning(matches)
        raise ValueError('Dublettenstand hat sich geändert. Erneut ohne Bestätigung prüfen.')
    return ids

def create_manual(db, fields, confirmed_duplicates=None, *, language='de'):
    # Only the initial, app-authored labels are localized. Existing records
    # and the person's own entries are never rewritten when the UI switches.
    if language not in ('de', 'en'):
        raise ValueError('Nicht unterstützte Sprache')
    if language == 'en':
        status, availability = 'Collected', 'Unverified'
        evidence = 'Entered manually. The posting and requirements have not been independently verified.'
        missing_link = ' No source link provided.'
    else:
        status, availability = 'Gesammelt', 'Ungeprüft'
        evidence = 'Manuell erfasst; Anzeige und Anforderungen nicht unabhängig geprüft.'
        missing_link = ' Kein Quellenlink hinterlegt.'
    strings(fields, (*MANUAL_FIELDS, *MANUAL_OPTIONAL_RESEARCH, 'followup_on'))
    if not set(MANUAL_FIELDS) <= fields.keys():
        raise ValueError('Manuelle Erfassung benötigt die dokumentierten Grundfelder')
    fields = {k:(v if k in ('notes','next_step') else v.strip()) for k,v in fields.items()}
    if not fields['employer'] or not fields['title']:
        raise ValueError('Arbeitgeber und Titel sind erforderlich')
    followup_on=fields.get('followup_on','')
    if followup_on and valid_calendar_day(followup_on,'Wiedervorlage').year < 1000:
        raise ValueError('Wiedervorlage benötigt ein Jahr zwischen 1000 und 9999')
    if confirmed_duplicates is None:
        confirmed_duplicates = []
    if not isinstance(confirmed_duplicates,list) or any(not isinstance(x,str) for x in confirmed_duplicates) or len(set(confirmed_duplicates)) != len(confirmed_duplicates):
        raise ValueError('Ungültige Dublettenbestätigung')
    # Hold a short write lock so warning and insertion use the same current state.
    with db:
        db.execute('BEGIN IMMEDIATE')
        ids=check_duplicates(duplicate_matches(db,fields),confirmed_duplicates)
        rid='LOCAL-'+secrets.token_hex(8).upper()
        research=dict.fromkeys(CSV_RESEARCH,'')
        research.update({k:fields[k] for k in ('employer','title','url','location','employment')})
        research.update({k: fields[k] for k in MANUAL_OPTIONAL_RESEARCH if k in fields})
        research.update({'availability':availability,'added_on':today_berlin().isoformat(),
                         'evidence':evidence + ('' if fields['url'] else missing_link)})
        personal=dict.fromkeys(PERSONAL,'')
        personal.update({k:fields[k] for k in ('priority','notes','next_step')})
        personal['application_status']=status
        personal['followup_on']=followup_on
        db.execute('INSERT INTO jobs(id,research,updated_at) VALUES (?,?,?)',(rid,dump(research),now()))
        db.execute('INSERT INTO personal(job_id,payload,updated_at) VALUES (?,?,?)',(rid,dump(personal),now()))
        log(db,'manual_create',rid,dump({'duplicate_ids_explicitly_confirmed':ids,'provenance':'manual_unverified'}))
    return {'id':rid,'created':True}

def correct_research(db, rid, version, patch, reason, confirmed_duplicates=None, review=None):
    """Manual research edit; optional user-reported source check, never automatic verification."""
    valid_id(rid);strings(patch,CORRECTION_FIELDS)
    if type(version) is not int or version<1 or (not patch and review is None):
        raise ValueError('Rechercheversion und Korrektur oder Quellenprüfung erforderlich')
    if review is not None:
        strings(review, ('url','checked_on'))
        if set(review) != {'url','checked_on'} or not valid_url(review['url']):
            raise ValueError('Quellenprüfung braucht einen http(s)-Quellenlink und Prüftag')
        valid_calendar_day(review['checked_on'], 'Prüftag')
        if review['checked_on'] > today_berlin().isoformat():
            raise ValueError('Prüftag darf nicht in der Zukunft liegen')
    # A manual deadline assertion supplies its own source evidence, like a proposal.
    validate_deadline_patch(patch, [{'url':patch.get('deadline_source_url',''),
                                    'checked_at':patch.get('deadline_checked_on','')}])
    if patch.get('deadline_checked_on','') > today_berlin().isoformat():
        raise ValueError('Frist-Prüftag darf nicht in der Zukunft liegen')
    if not isinstance(reason,str) or not reason.strip() or len(reason)>2000 or '\x00' in reason:
        raise ValueError('Kurze Korrekturbegründung erforderlich (maximal 2000 Zeichen)')
    patch={k:(v.strip() if k!='requirements' else v) for k,v in patch.items()}
    if any(k in patch and not patch[k] for k in ('employer','title')):
        raise ValueError('Arbeitgeber und Titel dürfen nicht leer sein')
    with db:
        db.execute('BEGIN IMMEDIATE')
        current=db.execute('SELECT research,version FROM jobs WHERE id=?',(rid,)).fetchone()
        if current is None or current['version']!=version:
            raise ValueError('Recherche zwischenzeitlich geändert oder unbekannte ID. Eingabe sichern und neu laden.')
        previous=json.loads(current['research'])
        changes={k:v for k,v in patch.items() if v!=previous.get(k,'')}
        if not changes and review is None:return {'id':rid,'version':version,'changed':False}
        merged={**previous,**changes}
        duplicates=check_duplicates(duplicate_matches(db,merged,rid),confirmed_duplicates)
        note=(f'Manuelle Korrektur am {today_berlin().isoformat()}: '+(', '.join(changes) or 'Angaben unverändert')+'. '+reason.strip()+
              '\nKeine unabhängige Quellenprüfung. Frühere Belege gelten nicht automatisch für korrigierte Angaben.'+
              (' Bisheriger allgemeiner Prüftag: '+previous['checked_on']+'.' if previous.get('checked_on') else ''))
        if set(changes) & set(DEADLINE) and any(previous.get(k,'') for k in DEADLINE):
            note+='\nFrühere Fristangaben (historisch): '+dump({k:previous.get(k,'') for k in DEADLINE})
        if review is not None:
            note=(f'Eigene Quellenprüfung dokumentiert am {today_berlin().isoformat()}. '
                  f'Quelle: {review["url"]} · geprüft am {review["checked_on"]}.\n'
                  f'Prüfumfang / Beleg / Grenzen: {reason.strip()}\n'
                  'Angaben der bearbeitenden Person; nicht automatisch oder unabhängig verifiziert.\n\n'+note)
        merged['evidence']=note+('\n\nFrühere Belegnotizen:\n'+previous['evidence'] if previous.get('evidence') else '')
        merged['checked_on']=review['checked_on'] if review is not None else ''
        strings(merged,RESEARCH)  # Fail without truncating an already long evidence history.
        db.execute('UPDATE jobs SET research=?,version=version+1,updated_at=? WHERE id=?',(dump(merged),now(),rid))
        log(db,'manual_research_correction',rid,dump({'base_version':version,'reason':reason.strip(),
            'before':{k:previous.get(k,'') for k in changes},'after':changes,
            'duplicate_ids_explicitly_confirmed':duplicates,'source_review':review,
            'previous_checked_on':previous.get('checked_on',''),'checked_on':merged['checked_on']}))
    return {'id':rid,'version':version+1,'changed':True}

def validate_proposal_document(document, *, staged_day=None):
    if not isinstance(document,dict) or set(document) != {'schema_version','proposals'} or type(document['schema_version']) is not int or document['schema_version'] != 1:
        raise ValueError('Vorschlagsschema muss Version 1 sein')
    entries = document['proposals']
    if not isinstance(entries, list) or not 1 <= len(entries) <= MAX_PROPOSALS:
        raise ValueError('1–100 Vorschläge pro Datei erlaubt')
    seen = set()
    clean = []
    latest_day = staged_day if staged_day is not None else today_berlin()
    date_limit = (' darf nicht nach dem Tag der Vormerkung liegen' if staged_day is not None
                  else ' darf nicht in der Zukunft liegen (Europe/Berlin)')
    for p in entries:
        if not isinstance(p, dict) or set(p) != {'id','base_version','research','sources','rationale'}:
            raise ValueError('Vorschlagsfelder: id, base_version, research, sources, rationale')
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
                # JSON originally accepted unpadded month/day; keep historical
                # agent documents usable. The new CSV format is strict.
                checked_date = datetime.strptime(source['checked_at'],'%Y-%m-%d').date()
            except (ValueError,TypeError):
                raise ValueError('Quellendatum in checked_at benötigt einen Kalendertag (YYYY-MM-DD)') from None
            if checked_date > latest_day:
                raise ValueError('Quellen-Prüfdatum'+date_limit)
        for field in ('checked_on','added_on'):
            if patch.get(field) and valid_calendar_day(patch[field],field) > latest_day:
                raise ValueError(field+date_limit)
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
    document = {'schema_version':1,'proposals':[]}
    fingerprints = {}
    try:
        headers = reader.fieldnames or []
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
            rid = row['id']
            fingerprints[rid] = row.get('base_fingerprint','')
            document['proposals'].append({
                'id':rid,'base_version':int(row['base_version']),
                'research':{key:row[key] for key in INTAKE_CSV_RESEARCH if row.get(key,'').strip()},
                'sources':[{'url':row['source_url'],'checked_at':row['checked_at'],'note':row['source_note']}],
                'rationale':row['rationale'],
            })
    except csv.Error:
        raise ValueError(f'CSV-Zeile {reader.line_num}: ungültiges CSV-Format oder Feld zu groß') from None
    return document,fingerprints


def unique_json_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError('JSON enthält doppelte Feldnamen')
    return result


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
    fingerprints = None
    if body['format'] == 'csv':
        document,fingerprints = read_intake_csv(text)
    else:
        try:
            document = json.loads(text,object_pairs_hook=unique_json_object)
        except (json.JSONDecodeError,RecursionError):
            raise ValueError('Ungültiges JSON für Recherchevorschläge') from None
    return validate_proposal_document(document),fingerprints,hashlib.sha256(raw).hexdigest()


def proposal_target_issues(entry, current_version, pending_ids):
    rid = entry['id']
    issues = []
    if entry['base_version'] != current_version:
        issues.append(('stale_base_version',f'Veraltete Basis für {rid}: aktuell {current_version}. Recherche neu exportieren und abgleichen.'))
    if rid in pending_ids:
        issues.append(('pending_proposal_exists',f'Für {rid} liegt bereits ein offener Vorschlag vor. Zuerst diesen prüfen.'))
    return issues


def proposal_plan(db, entries, fingerprints=None):
    jobs_by_id = {rid:(json.loads(raw),version)
                  for rid,raw,version in db.execute('SELECT id,research,version FROM jobs ORDER BY id')}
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
        if fingerprints is not None:
            fingerprint = fingerprints[rid]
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
        rows.append({
            'id':rid,'base_version':entry['base_version'],'current_version':current_version,'issues':issues,
            'duplicate_ids':[other for other,(research,_) in jobs_by_id.items()
                             if other != rid and duplicate_reasons(candidate,research)],
            'batch_duplicate_ids':[],
            'pending_duplicate_ids':sorted({other for other,research in pending_candidates
                                            if other != rid and duplicate_reasons(candidate,research)}),
            'changes':{key:{'current':current.get(key,''),'incoming':value}
                       for key,value in patch.items() if current.get(key,'') != value},
            'staged_patch':patch,
            'employer':candidate.get('employer',''),'title':candidate.get('title',''),
            'sources':entry['sources'],'rationale':entry['rationale'],
        })
    for index,candidate in enumerate(candidates):
        for other_index in range(index+1,len(candidates)):
            if duplicate_reasons(candidate,candidates[other_index]):
                rows[index]['batch_duplicate_ids'].append(rows[other_index]['id'])
                rows[other_index]['batch_duplicate_ids'].append(rows[index]['id'])
    return rows,snapshot,max(latest.values(),default=0)


def check_proposal(db, document):
    """Keep the CLI readiness report compatible with existing consumers."""
    rows,_,_ = proposal_plan(db,validate_proposal_document(document))
    keys = ('id','base_version','current_version','duplicate_ids','batch_duplicate_ids')
    results = [{**{key:row[key] for key in keys},'issues':[code for code,_ in row['issues']]} for row in rows]
    return {'kind':'proposal_preflight','read_only':True,'snapshot_only':True,'sources_verified':False,
            'ready_to_stage':all(not row['issues'] for row in rows),'proposals':results}


def insert_proposals(db, entries):
    ids = []
    for p in entries:
        cur = db.execute('INSERT INTO proposals(job_id,base_version,patch,sources,rationale,created_at) VALUES (?,?,?,?,?,?)',
                (p['id'],p['base_version'],dump(p['research']),dump(p['sources']),p['rationale'],now()))
        ids.append(cur.lastrowid)
    log(db,'proposals_staged',detail=dump({'ids':ids}))
    return {'proposal_ids':ids}


def stage(db, document):
    clean = validate_proposal_document(document)
    with db:
        db.execute('BEGIN IMMEDIATE')
        entries = []
        for p in clean:
            current = db.execute('SELECT research,version FROM jobs WHERE id=?',(p['id'],)).fetchone()
            pending = db.execute("SELECT 1 FROM proposals WHERE job_id=? AND state='pending'",(p['id'],)).fetchone()
            issues = proposal_target_issues(p,current['version'] if current else 0,{p['id']} if pending else ())
            if issues:
                raise ValueError(issues[0][1])
            previous = json.loads(current['research']) if current else None
            entries.append({**p,'research':proposal_effective_patch(p['research'],p['sources'],previous)})
        return insert_proposals(db,entries)


class IntakeConflict(ValueError):
    pass


def intake_snapshot(db, entries, fingerprints, input_hash):
    rows,snapshot,proposal_id_floor = proposal_plan(db,entries,fingerprints)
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
        payload = dump([target,input_hash,fingerprints is not None,snapshot,rows]).encode()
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
    entries,fingerprints,input_hash = read_intake_request(body,staging=True)
    with db:
        db.execute('BEGIN IMMEDIATE')
        preview = intake_snapshot(db,entries,fingerprints,input_hash)
        if not preview['ready_to_stage'] or not hmac.compare_digest(preview['preview_token'],body['preview_token']):
            raise IntakeConflict('Vorschau passt nicht mehr zu Datei oder Arbeitsbestand. Eingabe erneut prüfen; nichts vorgemerkt.')
        return insert_proposals(db,[{**p,'research':row['staged_patch']} for p,row in zip(entries,preview['rows'])])

def proposals(db):
    result=[]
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
                p['duplicates'] = duplicate_matches(db,candidate,r['job_id'])
        result.append(p)
    return result


def proposal_staging_day(created_at):
    # Judge historical claims by the recorded staging day, even after restore.
    try:
        created = datetime.fromisoformat(created_at)
        if created.tzinfo is None:
            raise ValueError
        return created.astimezone(ZoneInfo('Europe/Berlin')).date()
    except (ValueError,TypeError,OverflowError):
        raise ValueError('Ungültiger Zeitpunkt der Vormerkung') from None


def reviewable_proposal_candidate(proposal, current):
    if (current['version'] if current else 0) != proposal['base_version']:
        raise ValueError('Recherche zwischenzeitlich geändert. Vorschlag verwerfen und auf neuer Basis erstellen.')
    previous = json.loads(current['research']) if current else None
    raw_patch = proposal['patch']
    sources = proposal['sources']
    try:
        staged_day = proposal_staging_day(proposal['created_at'])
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


def resolve(db, pid, accept, confirmed_duplicates=None):
    if type(pid) is not int or type(accept) is not bool:
        raise ValueError('Ungültige Entscheidung')
    with db:
        db.execute('BEGIN IMMEDIATE')
        p = db.execute("SELECT * FROM proposals WHERE id=? AND state='pending'",(pid,)).fetchone()
        if not p:
            raise ValueError('Vorschlag ist nicht mehr offen')
        if accept:
            current = db.execute('SELECT * FROM jobs WHERE id=?',(p['job_id'],)).fetchone()
            candidate = reviewable_proposal_candidate(
                {**dict(p),'patch':json.loads(p['patch']),'sources':json.loads(p['sources'])},
                current,
            )
            duplicate_ids=check_duplicates(duplicate_matches(db,candidate,p['job_id']),confirmed_duplicates)
            if current:
                db.execute('UPDATE jobs SET research=?,version=version+1,updated_at=? WHERE id=?',(dump(candidate),now(),p['job_id']))
            else:
                merged = {k:candidate.get(k,'') for k in RESEARCH}
                db.execute('INSERT INTO jobs(id,research,updated_at) VALUES (?,?,?)',(p['job_id'],dump(merged),now()))
                db.execute('INSERT INTO personal(job_id,payload,updated_at) VALUES (?,?,?)',(p['job_id'],dump({k:'' for k in PERSONAL}),now()))
        state = 'accepted' if accept else 'rejected'
        db.execute('UPDATE proposals SET state=?,resolved_at=? WHERE id=?',(state,now(),pid))
        log(db,'proposal_'+state,p['job_id'],dump({'proposal_id':pid,'duplicate_ids_explicitly_confirmed':duplicate_ids if accept else []}))
    return {'state':state}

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
    if type(version) is not int or version<0 or (rid is None and version!=0):
        raise ValueError('Ungültige Bausteinversion')
    if rid is not None: valid_id(rid)
    with db:
        db.execute('BEGIN IMMEDIATE')
        if rid is None:
            rid='TEXT-'+secrets.token_hex(8).upper();version=1
            db.execute('INSERT INTO snippets(id,title,body,updated_at) VALUES (?,?,?,?)',(rid,title,body,now()))
        else:
            cursor=db.execute('UPDATE snippets SET title=?,body=?,version=version+1,updated_at=? WHERE id=? AND version=?',(title,body,now(),rid,version))
            if cursor.rowcount != 1:
                raise ValueError('Baustein zwischenzeitlich geändert. Eigene Eingabe sichern und neu laden; nichts überschrieben.')
            version+=1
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
            return json.loads(raw)
        except (ValueError,TypeError,RecursionError):
            raise ValueError('Sicherung: unlesbare JSON-Nutzdaten in '+label)
    def version(value, minimum=1):
        if type(value) is not int or value<minimum:
            raise ValueError('Sicherung: ungültige Versionsnummer')
    try:
        for rid,raw,v in source.execute('SELECT id,research,version FROM jobs'):
            valid_id(rid);version(v)
            research=strings(payload(raw,'jobs.research'),RESEARCH)
            if not set(CSV_RESEARCH)<=set(research) or not research['employer'].strip() or not research['title'].strip():
                raise ValueError('Sicherung: unvollständige Recherchefelder')
        for rid,raw,v in source.execute('SELECT job_id,payload,version FROM personal'):
            valid_id(rid);version(v)
            validate_personal_record(payload(raw, 'personal.payload'))
        for rid,v,raw_patch,raw_sources,rationale,state,created,resolved in source.execute('SELECT job_id,base_version,patch,sources,rationale,state,created_at,resolved_at FROM proposals'):
            valid_id(rid);version(v,0)
            if not isinstance(created,str) or (resolved is not None and not isinstance(resolved,str)):
                raise ValueError('Sicherung: ungültige Vorschlagsmetadaten')
            patch=proposal_patch(payload(raw_patch,'proposals.patch'),v)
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
            validate_deadline_patch(patch, sources)
        if source.execute('PRAGMA user_version').fetchone()[0] == 2:
            for rid,title,body,v,updated in source.execute('SELECT * FROM snippets'):
                valid_id(rid);snippet_fields(title,body);version(v)
                if not isinstance(updated,str):raise ValueError('Ungültige Bausteinmetadaten')
        for imported,name,sha,count,added,updated in source.execute('SELECT imported_at,source_name,sha256,row_count,added,updated FROM imports'):
            if any(not isinstance(value,str) for value in (imported,name,sha)):
                raise ValueError('Sicherung: ungültige Importmetadaten')
            for value in (count,added,updated):version(value,0)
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
    return {'path':str(target),'filename':target.name,'counts':counts,'active_unchanged':True,
            'start_command':shlex.join(['python3',str(ROOT/'cockpit.py'),'--db',str(target),'serve'])}

class Handler(BaseHTTPRequestHandler):
    # Browser preconnections must not hold this single-writer server indefinitely.
    timeout = 5

    def log_message(self, fmt, *args):
        # Log routes/status only, never payloads or token.
        print('%s %s' % (getattr(self,'command','-'),getattr(self,'path','-').split('?')[0]), file=sys.stderr)

    def send(self, status, payload, content_type='application/json; charset=utf-8', attachment=None):
        body = dump(payload).encode() if content_type.startswith('application/json') else payload
        self.send_response(status)
        self.send_header('Content-Type',content_type)
        self.send_header('Content-Length',str(len(body)))
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
        if attachment:
            self.send_header('Content-Disposition',f'attachment; filename="{attachment}"')
        self.end_headers()
        self.wfile.write(body)

    def host_ok(self):
        return self.headers.get('Host') == self.server.expected_host

    def do_GET(self):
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
        if route == '/api/calendar':
            return self.send(200,{'calendar_today':today_berlin().isoformat(),'calendar_timezone':'Europe/Berlin'})
        if route == '/api/state':
            db = self.server.db
            # A separate CLI writer can commit between the jobs and proposal queries.
            with db:
                db.execute('BEGIN')
                snapshot = {
                    'jobs': jobs(db), 'proposals': proposals(db), 'snippets': snippets(db),
                    'imports': [dict(r) for r in db.execute('SELECT * FROM imports ORDER BY id DESC LIMIT 10')],
                }
            for job in snapshot['jobs']:
                job['catalog'] = catalog_metadata(job['research'])
            active_path = Path(db.execute('PRAGMA database_list').fetchone()[2]).resolve()
            snapshot.update(csrf=self.server.token, calendar_today=today_berlin().isoformat(),
                            calendar_timezone='Europe/Berlin',
                            active_database={'name': active_path.name, 'path': str(active_path)})
            if self.server.application_build:
                snapshot['application_build'] = self.server.application_build
            return self.send(200,snapshot)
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
        if not self.host_ok() or self.headers.get('Origin') != 'http://'+self.server.expected_host or not secrets.compare_digest(self.headers.get('X-Cockpit-Token',''), self.server.token):
            return self.send(403,{'error':'Nur lokale Oberfläche mit gültigem Sitzungstoken erlaubt'})
        if self.headers.get('Content-Type') != 'application/json':
            return self.send(415,{'error':'JSON erforderlich'})
        try:
            length = int(self.headers.get('Content-Length','0'))
            if not 0 < length <= MAX_BYTES:
                raise ValueError('Ungültige Größe, maximal 20 MB')
            body = json.loads(self.rfile.read(length))
            route = urlsplit(self.path).path
            if route == '/api/snippets':
                result = save_snippet(self.server.db,body)
            elif route == '/api/restore-copy':
                result = restore_uploaded_copy(self.server.db,body)
                # The restored copy stays inactive; handoff must retain this server's port.
                port = self.server.server_address[1]
                inspect_command = ['python3', str(ROOT/'cockpit.py'), '--db', result['path'], 'inspect-db']
                if self.server.container_listener:
                    result['start_mode'] = 'container'
                    inspect_command = ['docker', 'compose', 'exec', 'app', *inspect_command]
                    command = ['env', 'JOBCOCKPIT_DB=' + result['filename'], f'JOBCOCKPIT_PORT={port}',
                               'docker', 'compose', 'up', '-d', 'app']
                else:
                    result['start_mode'] = 'native'
                    command = ['python3', str(ROOT/'cockpit.py'), '--db', result['path'],
                               'serve', '--port', str(port)]
                result['start_command'] = shlex.join(command)
                result['inspect_command'] = shlex.join(inspect_command)
                result['start_url'] = f'http://127.0.0.1:{port}/'
            elif route == '/api/manual':
                result = create_manual(self.server.db,body['fields'],body.get('confirmed_duplicates'),
                                       language=body.get('language','de'))
            elif route == '/api/correct-research':
                result = correct_research(self.server.db,body['id'],body['version'],body['patch'],body['reason'],body.get('confirmed_duplicates'),body.get('review'))
            elif route == '/api/personal':
                if not isinstance(body, dict) or set(body) - {'id', 'version', 'personal', 'cover_letter_draft', 'favorite'}:
                    raise ValueError('Unbekannte persönliche Eingabe')
                result = save_personal(self.server.db,body['id'],body['personal'],body['version'],body.get('cover_letter_draft'),body.get('favorite'))
            elif route == '/api/selection':
                result = save_selection(self.server.db, body)
            elif route == '/api/intake/preview':
                result = intake_preview(self.server.db,body)
            elif route == '/api/intake/stage':
                result = intake_stage(self.server.db,body)
            elif route == '/api/proposals':
                result = stage(self.server.db,body)
            elif route == '/api/resolve':
                result = resolve(self.server.db,body['id'],body['accept'],body.get('confirmed_duplicates'))
            else:
                return self.send(404,{'error':'Nicht gefunden'})
            return self.send(200,result)
        except DuplicateWarning as exc:
            return self.send(409,{'error':str(exc),'duplicates':exc.matches})
        except (IntakeConflict, PersonalConflict) as exc:
            return self.send(409,{'error':str(exc)})
        except sqlite3.Error:
            return self.send(400,{'error':'Datenbankvorgang fehlgeschlagen. Keine internen Daten angezeigt.'})
        except (ValueError,KeyError,TypeError,OSError) as exc:
            return self.send(400,{'error':str(exc)})


def serve_local(path, port, *, container_listener=False):
    # A failed port check/bind must not create or migrate a working database.
    if not 1024 <= port <= 65535:
        raise ValueError('Port muss 1024–65535 sein')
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
        db = connect(path)
        init(db)
        server.db=db; server.token=secrets.token_urlsafe(32)
        server.container_listener = container_listener
        server.expected_host=f'127.0.0.1:{port}'
        mode = 'Container; Host-Port nur an 127.0.0.1 veröffentlichen' if container_listener else 'nur lokal'
        print(f'Jobcockpit {mode}: http://{server.expected_host}',flush=True)
        try: server.serve_forever()
        except KeyboardInterrupt: pass
    finally:
        try:
            if db is not None: db.close()
        finally: server.server_close()

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db',type=Path,required=True,help='Datenbank bewusst wählen (bei restore: neues Ziel); kein stiller Standardbestand')
    sub = parser.add_subparsers(dest='command',required=True)
    imp = sub.add_parser('import-csv'); imp.add_argument('csv',type=Path)
    decision = imp.add_mutually_exclusive_group()
    decision.add_argument('--preview',action='store_true',help='Nur lesende vollständige Konfliktvorschau; keine Datei/Migration')
    decision.add_argument('--accept-preview',metavar='TOKEN',help='Genau die geprüfte Vorschau übernehmen; veralteter Token bricht ab')
    decision.add_argument('--keep-existing',action='store_true',help='Konfliktzeilen vollständig behalten; nur neue IDs importieren')
    pr = sub.add_parser('stage'); pr.add_argument('json',type=Path)
    cp = sub.add_parser('check-proposal'); cp.add_argument('json',type=Path)
    fv=sub.add_parser('preview-viewer-favorites');fv.add_argument('json',type=Path)
    fc=sub.add_parser('copy-viewer-favorites');fc.add_argument('json',type=Path);fc.add_argument('destination',type=Path)
    sub.add_parser('export-json')
    sub.add_parser('inspect-db',help='Vorhandene Datenbank nur lesend prüfen, ohne Inhalte auszugeben')
    er = sub.add_parser('export-research'); er.add_argument('destination',type=Path); er.add_argument('--id',action='append',dest='selected_ids',help='Nur diese exakte Stellen-ID exportieren; wiederholbar, ohne Option alle Stellen')
    ex = sub.add_parser('export-csv'); ex.add_argument('destination',type=Path)
    ba = sub.add_parser('backup'); ba.add_argument('destination',type=Path)
    rs = sub.add_parser('restore'); rs.add_argument('source',type=Path)
    serve = sub.add_parser('serve'); serve.add_argument('--port',type=int,default=8765)
    serve.add_argument('--container-listener',action='store_true',
        help='Nur im Bridge-Container: auf 0.0.0.0 lauschen; Host-Port muss an 127.0.0.1 gebunden sein')
    args = parser.parse_args()
    os.umask(0o077)
    if args.command == 'inspect-db':
        print(dump(inspect_database(args.db))); return
    if args.command == 'check-proposal':
        with args.json.open('rb') as source:raw=source.read(MAX_BYTES+1)
        if len(raw)>MAX_BYTES:raise ValueError('Datei zu groß, maximal 20 MB')
        document=json.loads(raw)
        validate_proposal_document(document)
        db=validate_backup(args.db)
        try:
            db.row_factory=sqlite3.Row
            db.execute('BEGIN')  # One consistent read snapshot; no write lock or migration.
            result=check_proposal(db,document)
            print(dump(result))
        finally:db.close()
        if not result['ready_to_stage']:raise SystemExit(2)
        return
    if args.command in ('export-json','export-csv'):
        db=validate_backup(args.db)
        try:
            db.row_factory=sqlite3.Row
            if args.command == 'export-json':
                print(dump({'schema_version':1,'exported_at':now(),'jobs':jobs(db)}))
            else:
                write_new_export(args.destination,export_csv(db))
        finally: db.close()
        return
    if args.command == 'export-research':
        db=validate_backup(args.db)
        try:
            document=export_research(db,args.selected_ids)
            write_new_export(args.destination,(dump(document)+'\n').encode('utf-8'))
            print(str(args.destination))
        finally: db.close()
        return
    if args.command in ('preview-viewer-favorites','copy-viewer-favorites'):
        with args.json.open('rb') as f:raw=f.read(1024*1024+1)
        ids=viewer_favorite_ids(raw)
        if args.command == 'copy-viewer-favorites':
            print(dump(copy_viewer_favorites(args.db,args.destination,raw)))
        else:
            db=validate_backup(args.db)
            try:print(dump(preview_viewer_favorites(db,ids)))
            finally:db.close()
        return
    if args.command == 'backup':
        db=validate_backup(args.db)
        try:print(backup(db,args.destination))
        finally:db.close()
        return
    if args.command == 'restore':
        print(restore(args.source,args.db)); return
    if args.command == 'serve':
        serve_local(args.db,args.port,container_listener=args.container_listener); return
    # Validate immutable input bytes before creating or migrating a database.
    # State-dependent proposal conflicts are still checked under the write lock.
    if args.command in ('import-csv','stage'):
        input_path = args.csv if args.command == 'import-csv' else args.json
        with input_path.open('rb') as source: raw = source.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES: raise ValueError('Datei zu groß, maximal 20 MB')
        if args.command == 'import-csv':
            parse_csv(raw)
        else:
            document = json.loads(raw)
            validate_proposal_document(document)
    if args.command == 'import-csv':
        # Preview and default conflict exit must not create/migrate/chmod the target.
        existing = args.db.exists()
        reader = validate_backup(args.db) if existing else None
        try:
            if reader is not None:reader.execute('BEGIN')
            preview = csv_import_preview(reader,raw,target_path=args.db)
        finally:
            if reader is not None:reader.close()
        if args.preview:
            print(dump(preview)); return
        if ((args.accept_preview is not None and args.accept_preview != preview['preview_token']) or
                (preview['conflicts'] and not (args.accept_preview or args.keep_existing))):
            raise CSVImportConflict(preview)
        if not preview['new_ids'] and (not preview['conflicts'] or args.keep_existing):
            # Nothing is to be written at this snapshot; do not even chmod/connect RW.
            result = {'rows':len(preview['unchanged_ids'])+len(preview['conflicts']),
                      'added':0,'updated':0,'unchanged':len(preview['unchanged_ids'])}
            if preview['conflicts']:result['skipped'] = len(preview['conflicts'])
            print(dump(result)); return
        db = connect(args.db)
        try:
            print(dump(import_csv(db,raw,args.csv.name,accept_preview=args.accept_preview,keep_existing=args.keep_existing)))
        finally:db.close()
        return
    db = connect(args.db)
    try:
        init(db)
        if args.command == 'stage':
            print(dump(stage(db,document)))
    finally:
        db.close()

if __name__ == '__main__':
    try: main()
    except CSVImportConflict as exc:
        print(dump(exc.preview))
        print('Konflikt oder veraltete Vorschau: nichts importiert. Recherche prüfen; dann --accept-preview TOKEN oder --keep-existing verwenden.',file=sys.stderr)
        sys.exit(2)
    except (ValueError,OSError,sqlite3.Error,csv.Error) as exc:
        sys.exit('Fehler: '+str(exc))
