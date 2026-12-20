"""Job field definitions and validation shared by capture, proposal intake, exports and restores."""

import json
import re
from datetime import date
from urllib.parse import urlsplit

# Preserve the documented job_fields.catalog_metadata import for existing callers.
from job_catalog import catalog_metadata as catalog_metadata

# Column order is part of the 26-column migration CSV format.
FIELDS = (
    'id', 'employer', 'title', 'priority', 'location', 'employment', 'application_status',
    'next_step', 'url', 'fit', 'requirements', 'hours', 'work_model', 'region',
    'company_context', 'salary', 'availability', 'notes', 'applied_on', 'followup_on',
    'checked_on', 'added_on', 'evidence', 'match_url', 'metadata_url', 'sources_url',
)
PERSONAL = ('priority', 'application_status', 'notes', 'next_step', 'applied_on', 'followup_on')
CSV_RESEARCH = tuple(key for key in FIELDS if key != 'id' and key not in PERSONAL)
DEADLINE = ('deadline_on', 'deadline_source_url', 'deadline_checked_on', 'deadline_note')
RESEARCH = CSV_RESEARCH + DEADLINE

# Research exports and agent CSVs have a narrower contract than historical JSON proposals.
SHAREABLE_RESEARCH = tuple(key for key in RESEARCH if key not in ('fit', 'match_url', 'metadata_url', 'sources_url'))
INTAKE_CSV_RESEARCH = tuple(key for key in SHAREABLE_RESEARCH if key not in ('checked_on', 'added_on'))
INTAKE_CSV_REQUIRED = ('id', 'base_version', 'source_url', 'checked_at', 'source_note', 'rationale')
CORRECTION_FIELDS = tuple(key for key in RESEARCH if key not in ('evidence', 'checked_on', 'added_on'))

MANUAL_FIELDS = ('employer', 'title', 'url', 'location', 'employment', 'priority', 'notes', 'next_step')
MANUAL_OPTIONAL_RESEARCH = ('work_model', 'hours', 'salary') + DEADLINE


def manual_records(fields, today, language='de'):
    """Split validated capture input. Localize only the defaults created here."""
    english = language == 'en'
    research = dict.fromkeys(CSV_RESEARCH, '')
    for key in ('employer', 'title', 'url', 'location', 'employment', *MANUAL_OPTIONAL_RESEARCH):
        if key in fields:
            research[key] = fields[key]
    evidence = ('Added manually. The posting and requirements have not been independently checked.'
                if english else 'Manuell erfasst; Anzeige und Anforderungen nicht unabhängig geprüft.')
    if not fields['url']:
        evidence += ' No posting link recorded.' if english else ' Kein Quellenlink hinterlegt.'
    research.update(availability='Unchecked' if english else 'Ungeprüft', added_on=today, evidence=evidence)
    personal = {key: fields.get(key, '') for key in PERSONAL}
    # A date records what the person entered. It cannot tell us their current
    # status (or whether to mark a job as a favourite). Keep the old default
    # only for a new lead with neither field filled.
    if not personal['application_status'] and not personal['applied_on']:
        personal['application_status'] = 'Collected' if english else 'Gesammelt'
    return research, personal


def correction_provenance(previous, changes, reason, review, today, language='de'):
    """Keep source-specific checks separate from the posting's own check date."""
    def text(de, en):
        return en if language == 'en' else de

    # As in proposal_effective_patch, only the resulting posting URL qualifies.
    # Recording a different source alone must not undo an earlier posting check.
    posting = changes.get('url', previous.get('url', ''))
    previous_check = previous.get('checked_on', '')
    checked_on = '' if changes else previous_check
    if review and posting and review['url'] == posting:
        checked_on = review['checked_on']

    fields = ', '.join(changes) or text('Angaben unverändert', 'details unchanged')
    note = text(f'Manuelle Korrektur am {today}: ', f'Manual correction on {today}: ') + fields + '. ' + reason
    note += text('\nKeine unabhängige Quellenprüfung. Frühere Belege gelten nicht automatisch für korrigierte Angaben.',
                 '\nNo independent source check. Previous evidence may not cover the corrected details.')
    if previous_check and (previous_check != checked_on or 'url' in changes):
        note += text(' Bisheriger allgemeiner Prüftag: ', ' Previous posting check · ') + previous_check + '.'
        if previous.get('url'):
            note += text(' Bisheriger Anzeigenlink · ', ' Previous posting URL · ') + previous['url']
    if set(changes).intersection(DEADLINE) and any(previous.get(k, '') for k in DEADLINE):
        old = {key: previous.get(key, '') for key in DEADLINE}
        note += text('\nFrühere Fristangaben (historisch): ', '\nPrevious deadline details · ')
        note += json.dumps(old, ensure_ascii=False, separators=(',', ':'))
    if review is not None:
        note = text(
            f'Eigene Quellenprüfung dokumentiert am {today}. '
            f'Quelle: {review["url"]} · geprüft am {review["checked_on"]}.\n'
            f'Prüfumfang / Beleg / Grenzen: {reason}\n'
            'Angaben der bearbeitenden Person; nicht automatisch oder unabhängig verifiziert.',
            f'Personal source check recorded on {today}. '
            f'Source · {review["url"]} · checked on {review["checked_on"]}.\n'
            f'Scope, evidence and limits · {reason}\n'
            'User-reported check. No automatic or independent verification.'
        ) + '\n\n' + note
    if previous.get('evidence'):
        note += text('\n\nFrühere Belegnotizen:\n', '\n\nEarlier evidence\n') + previous['evidence']
    return {'checked_on': checked_on, 'evidence': note}


def update_options(incoming, saved):
    """Fields a reviewer can propose from a new listing for an existing ID.

    The saved identity, link and dates of capture/checking never transfer.
    A deadline always travels with its own link, check date and evidence.
    """
    options = {}
    for key in INTAKE_CSV_RESEARCH:
        if key in ('employer', 'title', 'url') or key in DEADLINE:
            continue
        value = incoming.get(key, '')
        if value.strip() and value != saved.get(key, ''):
            options[key] = (key,)
    if (all(incoming.get(key, '').strip() for key in DEADLINE)
            and any(incoming[key] != saved.get(key, '') for key in DEADLINE)):
        options['deadline_on'] = DEADLINE
    return options


def valid_id(value):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}', value):
        raise ValueError('ID muss stabil sein: 1–80 Buchstaben/Ziffern oder _ . : -')
    return value


def valid_url(value):
    if not isinstance(value, str):
        return False
    try:
        parsed = urlsplit(value)
        return (parsed.scheme in ('http', 'https') and bool(parsed.hostname)
                and not parsed.username and not parsed.password)
    except ValueError:
        return False


def strings(obj, allowed, *, historical=False):
    """New job links must be usable by every input path, including the agent
    preview. Earlier backups used a less strict URL grammar. Keep them readable
    so a person can inspect or correct the original records."""
    if not isinstance(obj, dict) or set(obj) - set(allowed):
        raise ValueError('Unbekannte Felder; persönliche Felder sind im Recherchevorschlag nicht erlaubt')
    check_url = valid_url if historical else valid_proposal_source_url
    for key, value in obj.items():
        if not isinstance(value, str) or len(value) > 50000 or '\x00' in value:
            raise ValueError(f'Ungültiger Text in {key}')
        if key in ('url', 'match_url', 'metadata_url', 'sources_url', 'deadline_source_url') and value and not check_url(value):
            raise ValueError(f'Ungültiger http(s)-Link in {key}')
    return obj


def proposal_patch(value, base_version, *, historical=False):
    """Shared core constraints for staging, restoring and accepting a proposal."""
    patch = strings(value, RESEARCH, historical=historical)
    if not patch:
        raise ValueError('Leerer Vorschlag')
    if base_version == 0 and not all(patch.get(key, '').strip() for key in ('employer', 'title', 'url', 'evidence')):
        raise ValueError('Neue Stelle braucht employer, title, url und evidence')
    if any(key in patch and not patch[key].strip() for key in ('employer', 'title')):
        raise ValueError('Arbeitgeber/Titel darf nicht geleert werden')
    return patch


def shareable_research(research):
    return {key: value for key, value in research.items() if key in SHAREABLE_RESEARCH}


def personal_selection(personal):
    """An owner's explicit choice takes precedence over an imported viewer star."""
    if personal.get('declined') == 'yes':
        return 'pass'
    if personal.get('favorite', personal.get('viewer_favorite')) == 'yes':
        return 'saved'
    return 'undecided'


def selection_changes(decision):
    if decision not in ('saved', 'pass', 'undecided'):
        raise ValueError('Unbekannte persönliche Auswahl')
    return {'favorite': 'yes' if decision == 'saved' else 'no',
            'declined': 'yes' if decision == 'pass' else 'no'}


def validate_research_record(research):
    """Check a stored record without applying newer restrictions to old links."""
    strings(research, RESEARCH, historical=True)
    if not set(CSV_RESEARCH) <= research.keys() or not research['employer'].strip() or not research['title'].strip():
        raise ValueError('Sicherung: unvollständige Recherchefelder')
    # Older records may lack deadline fields. A nonempty deadline needs
    # its complete evidence group to be visible in the planner.
    if any(research.get(key) for key in DEADLINE):
        source = {'url': research.get('deadline_source_url'), 'checked_at': research.get('deadline_checked_on')}
        validate_deadline_patch(research, [source], historical=True)


def validate_personal_record(personal):
    strings(personal, (*PERSONAL, 'cover_letter_draft', 'viewer_favorite', 'favorite', 'declined'))
    if 'favorite' in personal and personal['favorite'] not in ('yes', 'no'):
        raise ValueError('Sicherung: ungültige persönliche Sternauswahl')
    if personal.get('viewer_favorite', '') not in ('', 'yes'):
        raise ValueError('Sicherung: ungültige importierte Sternmarkierung')
    if personal.get('declined', 'no') not in ('yes', 'no') or (
            personal.get('declined') == 'yes' and personal.get('favorite') != 'no'):
        raise ValueError('Sicherung: ungültige persönliche Auswahl')
    if not set(PERSONAL) <= personal.keys():
        raise ValueError('Sicherung: unvollständige persönliche Felder')


def valid_calendar_day(value, label):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', value):
        raise ValueError(label + ' benötigt YYYY-MM-DD')
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise ValueError('Ungültiger Kalendertag in ' + label) from None


def validate_deadline_patch(patch, sources, *, historical=False):
    if set(DEADLINE).isdisjoint(patch):
        return
    if not set(DEADLINE) <= patch.keys():
        raise ValueError('Frist nur vollständig: deadline_on, deadline_source_url, deadline_checked_on, deadline_note')
    values = [patch[key] for key in DEADLINE]
    if not any(values):
        return  # Clearing a previously recorded deadline removes all four fields together.
    if not all(value.strip() for value in values):
        raise ValueError('Frist braucht Datum, Quellenlink, Prüftag und Belegnotiz; oder alle vier Werte leeren')
    for field in ('deadline_on', 'deadline_checked_on'):
        if valid_calendar_day(patch[field], field).year < 1000 and not historical:
            raise ValueError('Frist und Prüftag brauchen ein Jahr zwischen 1000 und 9999')
    if not any(source['url'] == patch['deadline_source_url'] and source['checked_at'] == patch['deadline_checked_on']
               for source in sources):
        raise ValueError('Fristquelle und Prüftag müssen in sources identisch belegt sein')


def valid_proposal_source_url(value):
    if not valid_url(value) or re.search(r'[\x00-\x1f\x7f]', value):
        return False
    parts = urlsplit(value)
    if re.search(r'\s', parts.netloc):
        return False
    try:
        port = parts.port
    except ValueError:
        return False
    return port is None or 0 <= port <= 65535


def proposal_effective_patch(patch, sources, previous, *, allow_empty=False):
    """Protect provenance when preparing a fresh proposal or applying stored ones."""
    effective = dict(patch)
    if previous is not None:
        if 'added_on' in patch and patch['added_on'] != previous.get('added_on', ''):
            raise ValueError('Erfassungsdatum (added_on) ist für bestehende Stellen geschützt')
        effective.pop('added_on', None)
    current = previous or {}
    checked_on = patch.get('checked_on', '')
    previous_url = current.get('url', '')
    listing_url = patch.get('url', previous_url)
    if checked_on:
        valid_calendar_day(checked_on, 'Allgemeiner Prüftag (checked_on)')
        if not listing_url or not any(
            source['url'] == listing_url and source['checked_at'] == checked_on and source['note'].strip()
            for source in sources
        ):
            raise ValueError('Allgemeiner Prüftag (checked_on) braucht den Anzeigenlink und denselben tatsächlichen Prüftag in sources')
    previous_check = current.get('checked_on', '')
    changes_research = any(key in patch and patch[key] != current.get(key, '') for key in CORRECTION_FIELDS)
    if previous_check and changes_research and 'checked_on' not in patch:
        effective['checked_on'] = ''

    if previous is not None:
        # The same calculation is safe at staging and resolution. Already-preserved
        # text stays intact, while old pending documents cannot replace that history.
        prior_evidence = current.get('evidence', '')
        incoming_evidence = patch.get('evidence', '')
        if not incoming_evidence.strip():
            incoming_evidence = ''
        has_check_change = previous_check and (
            ('checked_on' in effective and effective['checked_on'] != previous_check) or
            listing_url != previous_url
        )
        if has_check_change or 'evidence' in patch:
            old_prefix = prior_evidence + '\n\n' if prior_evidence else ''
            historical_check = ''
            if has_check_change:
                historical_check = f'Bisheriger allgemeiner Prüftag zum früheren Recherchestand: {previous_check}.'
                if previous_url:
                    historical_check += ' Anzeigenlink: ' + previous_url
            if incoming_evidence.startswith(old_prefix):
                incoming_evidence = incoming_evidence[len(old_prefix):]
            if incoming_evidence == prior_evidence or incoming_evidence == historical_check:
                incoming_evidence = ''
            elif historical_check and incoming_evidence.startswith(historical_check + '\n\n'):
                incoming_evidence = incoming_evidence[len(historical_check) + 2:]
            evidence = '\n\n'.join(part for part in (prior_evidence, historical_check, incoming_evidence) if part)
            if evidence != prior_evidence:
                effective['evidence'] = evidence
            else:
                effective.pop('evidence', None)
    strings(effective, RESEARCH)
    if not effective and not allow_empty:
        raise ValueError('Vorschlag enthält keine speicherbare Rechercheänderung')
    return effective
