"""Job field definitions and validation shared by capture, proposal intake, exports and restores."""

import re
from datetime import date
from unicodedata import normalize
from urllib.parse import urlsplit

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
MANUAL_OPTIONAL_RESEARCH = ('work_model', 'hours', 'salary')


CATALOG_UNKNOWN = 'Unklar'

# These aliases collect different spellings of the same place. A new, plainly
# written place can also pass the standalone-place check below.
CATALOG_PLACES = {
    'Deutschland': r'deutschland(?:weit)?|bundesweit|germany',
    'Weltweit': r'weltweit|worldwide',
    'Österreich': r'österreich|austria',
    'Schweiz': r'schweiz|switzerland',
    'Bayern': r'bayern',
    'Baden-Württemberg': r'baden-württemberg',
    'Hessen': r'hessen',
    'Rhein-Main': r'rhein-main(?:-gebiet)?|rhein-main-region',
    'DACH': r'dach(?:-raum)?',
    'Europa': r'europa(?:weit)?|eu(?:-weit)?|europe',
    'Frankfurt (Oder)': r'frankfurt\s*\(oder\)|frankfurt an der oder|frankfurt/oder',
    'Frankfurt am Main': r'frankfurt(?:\s+(?:am\s+main|a\.?\s*m\.?))?|frankfurter raum',
    'Köln': r'köln|cologne',
    'München': r'münchen|munich',
    'Nürnberg': r'nürnberg|nuremberg',
    'Düsseldorf': r'düsseldorf|duesseldorf',
    'Kronberg im Taunus': r'kronberg(?: im taunus)?',
    'Offenbach am Main': r'offenbach(?: am main)?',
    'Oberursel': r'oberursel(?:\s*\(taunus\))?',
    'Steinbach (Taunus)': r'steinbach\s*\(taunus\)',
    'Rüsselsheim am Main': r'rüsselsheim(?: am main)?',
    'Stuttgart': r'stuttgart',
    'Wiesbaden': r'wiesbaden',
    'Mainz': r'mainz',
    'Berlin': r'berlin',
    'Bonn': r'bonn',
    'Darmstadt': r'darmstadt',
    'Dortmund': r'dortmund',
    'Dresden': r'dresden',
    'Erfurt': r'erfurt',
    'Freiburg': r'freiburg(?: im breisgau)?',
    'Hamburg': r'hamburg',
    'Hannover': r'hannover|hanover',
    'Heidelberg': r'heidelberg',
    'Kassel': r'kassel',
    'Kiel': r'kiel',
    'Leipzig': r'leipzig',
    'Ludwigshafen': r'ludwigshafen(?: am rhein)?',
    'Mannheim': r'mannheim',
    'Münster': r'münster',
    'Obernburg': r'obernburg(?: am main)?',
    'Pforzheim': r'pforzheim',
    'Dreieich': r'dreieich',
    'Eschborn': r'eschborn',
    'Essen': r'essen',
    'Kleinostheim': r'kleinostheim',
    'Oestrich-Winkel': r'oestrich-winkel',
    'Hanau': r'hanau',
    'Heilbronn': r'heilbronn',
    'Neckarsulm': r'neckarsulm',
    'Wien': r'wien|vienna',
    'Zürich': r'zürich|zurich',
}
_PLACE_STARTS = tuple((label, re.compile(rf'(?:{names})(?!\w)', re.I))
                     for label, names in CATALOG_PLACES.items())
_PLACE_WORD = r'[A-ZÄÖÜ][a-zäöüßéèàáçñýźů]+(?:[-’\'][A-ZÄÖÜa-zäöüßéèàáçñýźů]+)*'
_STANDALONE_PLACE = re.compile(rf'{_PLACE_WORD}(?:\s+(?:(?:am|im|an der|an die|vor der|bei|in)\s+)?{_PLACE_WORD}){{0,2}}')
_NON_PLACE = re.compile(
    r'\b(?:remote|homeoffice|online|hybrid|mobil|präsenz|büro|offen|office|arbeitgeber|hauptsitz|'
    r'pendelreserve|einsatzort|arbeitsort|unbekannt|unbestimmt|diverse|standortwahl|umgebung|ausland|'
    r'homebase|kunden?|standorte?|standortoffen|region|metadaten|standortunabhängig|flexibel|'
    r'nebenstellen|hafen|reisen|rotation|woche|on[- ]?site|zuhause|absprache|vereinbarung|'
    r'nicht angegeben|nicht genannt|nicht beziffert|unklar)\b', re.I)
_NON_ROLE_PLACE = re.compile(
    r'\b(?:kein\w*|nicht|unklar|offen|arbeitgeber(?:standort)?|unternehmens(?:ort|adresse)|'
    r'[a-zäöü-]*hauptsitz|firmensitz|holdingstandort|sitz|optional\w*|reisegebiet|kunden(?:besuche|reisen|gebiet)|'
    r'arbeitgeberindex|sekundär\w*|\w*(?:portal|index)-?metadaten|metadaten|laut (?:kimeta|stepstone)|'
    r'(?:mit)?gelistet|im standortfeld|büro vorhanden|bürotreffen|zuordnung)\b', re.I)
_ROLE_PLACE_UNCLEAR = re.compile(
    r'\b(?:(?:einsatz(?:ort)?|arbeitsort)\s+(?:[a-zäöü]+\s+){0,2}(?:offen|unklar|unbekannt|nicht genannt)|'
    r'keine?\s+fest\w*\s+\w+\s+einsatz\s+zugesichert)\b', re.I)
_PLACE_PREFIX = re.compile(
    r'^(?:(?:auch|alternativ|darunter|raum|büro|(?:arbeits|stand|einsatz)?ort(?:e)?|'
    r'weitere einsatzorte|einsätze|erstes jahr)\b[ :]+|'
    r'\b(?:vollständig )?remote(?: innerhalb)?(?:\s*\(|[ :]+))+', re.I)
_LOCATION_ASIDE = re.compile(
    r'^(?:kopf|projekte?|kundeneinsätze|kundenreisen|arbeitgeber(?:standort)?|firmensitz|hauptsitz|'
    r'unternehmens(?:ort|adresse)|optional\w*|teamtreffen|kundenmobilität|kundenbesuche|'
    r'anzeigenkontext|forschungsgegenstand|weitere städte laut)\b|'
    r'^[\w-]+[- ](?:reisen|kunden(?:gebiet|besuche|reisen)?)\b|'
    r'^deutschlandweit\s+kunden(?:einsätze?|projekte?|reisen)\b', re.I)
_REGIONAL_PLACES = {
    'Deutschland', 'Weltweit', 'Österreich', 'Schweiz', 'Bayern', 'Baden-Württemberg',
    'Hessen', 'Rhein-Main', 'DACH', 'Europa',
}
_DASHES = str.maketrans('–—‑', '---')


def _catalog_text(value):
    text = normalize('NFKC', value or '').translate(_DASHES).strip()
    return re.sub(r'\bhome[ -]office\b', 'Homeoffice', text, flags=re.I)


def _catalog_locations(location):
    # Ignore sections about travel, employer location and ancillary metadata.
    # Keep explicit alternatives and named contractual or primary workplaces.
    places = []
    sections = re.split(r'[;\n]', location)
    uncertain = any(_ROLE_PLACE_UNCLEAR.search(section) for section in sections)
    for section_index, section in enumerate(map(str.strip, sections)):
        if _LOCATION_ASIDE.search(section) or re.search(r'\b(?:mit)?gelistet\b', section, re.I):
            continue
        # A slash in Frankfurt/Oder is part of the place name.
        section = re.sub(r'\bFrankfurt/Oder\b', 'Frankfurt (Oder)', section, flags=re.I)
        parts = re.split(r'([,/|]|\s+(?:oder|und|sowie)\s+)', section, flags=re.I)
        explicit_place = _PLACE_PREFIX.match(section)
        for index in range(0, len(parts), 2):
            part = parts[index].strip(' .')
            if _LOCATION_ASIDE.search(part) or _NON_ROLE_PLACE.search(part):
                continue
            part = _PLACE_PREFIX.sub('', part)
            for label, pattern in _PLACE_STARTS:
                if pattern.match(part):
                    if not uncertain or label in _REGIONAL_PLACES:
                        places.append(label)
                    break
            else:
                # After commas in a single section, an unrecognized proper name
                # may be an address or district following an existing place.
                candidate = re.split(r'\s*(?:\(|\s+-\s+)|\s+(?:bei|laut)\s+', part, maxsplit=1)[0]
                if (not uncertain and (section_index == 0 or explicit_place) and
                        (not index or parts[index - 1] != ',' or explicit_place) and len(candidate) <= 45 and
                        _STANDALONE_PLACE.fullmatch(candidate) and not _NON_PLACE.search(candidate)):
                    places.append(candidate)
    return list(dict.fromkeys(places))


_CATALOG_ASIDE = re.compile(
    r'\b(?:allgemein(?:e[rnms]?)?(?=[ ,:]|$)|für viele positionen|'
    r'karriere(?:-?faq|seite|übersicht)|arbeitgeber-?(?:faq|benefits)|unternehmensweit\w*|nur für andere\b|'
    r'\w*metadaten|aggregator\w*|sekundär\w*|'
    r'laut (?:linkedin|stepstone|kimeta|recruiter\w*|bisherig\w+|früher\w+|bestand)|'
    r'auf (?:mehreren )?(?:jobportalen|stepstone|kimeta)|portal(?=:)|'
    r'(?:portal|recruiter)\w*\s+(?:nennt|meldet|gibt an)|urlaubstage? bei|wohl|vermutlich|unklar,? ob)\b', re.I)
_CATALOG_NEGATED_BEFORE = re.compile(r'\b(?:kein\w*|nicht|ohne|no|not|without)\s+(?:[\w/-]+\s+){0,3}(?:[\w-]+/\s*)?$', re.I)
_CATALOG_NEGATED_AFTER = re.compile(
    r'^\s*(?:(?:-|/|und |oder )\s*[\w-]+\s*){0,2}'
    r'(?:(?:arbeit(?:en|smodell)?|option|modell|regelung)\s+)?(?:(?:ist|sind|wird|werden)\s+)?'
    r'(?:(?:in\s+\w+\s+|im\s+[\w -]+?\s+|noch\s+)?(?:offen|unklar|fraglich|unbekannt|unbestätigt|ungeklärt)\b|'
    r'nicht\s+(?:ausdrücklich\s+|aktuell\s+|sicher\s+)?(?:genannt|bestätigt|zugesichert|'
    r'belegt|angegeben|übernommen|angeboten|möglich|vorgesehen|verfügbar|nachgewiesen|gesichert|zugesagt|garantiert)|'
    r'(?:is )?not (?:available|confirmed|offered|guaranteed)|'
    r'ausgeschlossen\b|(?:nur\s+)?(?:allgemein\w*\s+benefit|sekundär\w*)\b|'
    r'bezeichnet\s+(?:schulungen|pm-methodik))', re.I)


def _catalog_clauses(value):
    parts = re.split(r'[;\n]|(?<=\?)\s+|\.(?=\s+[A-ZÄÖÜ]|\s*$)|,\s*(?=aber\b|jedoch\b|kein\w*\b|nicht\b|ohne\b)', value)
    return [clause for clause in map(str.strip, parts)
            if clause and not clause.endswith('?') and not _CATALOG_ASIDE.search(clause)]


def _catalog_has(clauses, expression):
    for clause in clauses:
        for match in re.finditer(expression, clause, re.I):
            before = clause[max(0, match.start() - 120):match.start()]
            after = clause[match.end():match.end() + 120]
            if not (_CATALOG_NEGATED_BEFORE.search(before) or _CATALOG_NEGATED_AFTER.match(after)):
                return True
    return False


_FULL_TIME = r'\b(?:vollzeit(?:stelle|rolle)?|full[ -]?time)\b(?!-stundenumfang)|\bvoll\s*-\s*(?:(?:oder|und(?:/oder)?|/)\s*)teilzeit\b|\b100[- ]*%[- ]pensum\b'
_PART_TIME = r'\b(?:teilzeit(?:stelle|rolle|modelle?)?|part[ -]?time)\b'
_CONTRACT_DURATION = (('Unbefristet', r'\bunbefristet\w*\b|\bpermanent contract\b'),
                      ('Befristet', r'\bbefristet\w*\b|\bfixed[ -]term\b'))
_DURATION_MENTION = re.compile(
    r'\b(?:(?:un)?befrist\w*|(?:vertrags?)?(?:dauer|laufzeit)|permanent contract|fixed[ -]term|'
    r'contract (?:duration|term)|vertrag (?:ist )?(?:offen|unklar|ungeklärt|widersprüchlich))\b', re.I)
_HOURS_CONTRACT_CLAUSE = re.compile(
    r'\b(?:arbeitsvertrag|vertrag|vertragsdauer|vertragslaufzeit|(?:fest)?anstellung|stelle|contract)\b|'
    r'(?:^|,\s*)(?:(?:un)?befristet|fixed[ -]term)\b', re.I)
_EMPLOYMENT_TYPES = {
    'Reguläre Stelle': r'\b(?:festanstellung|anstellung|direkteinstieg|angestellte\w*|absolventenrolle|'
                       r'regulär\w*\s+(?:[\w-]+-)?(?:stelle|rolle|beratung|teilzeit|vollzeit|voll-/teilzeit))\b',
    'Werkstudium': r'\bwerkstud(?:ium|ent\w*|ierende\w*)\b',
    'Praktikum': r'\b(?:\w*praktikum|internship)\b',
    'Trainee': r'\b(?:trainee\w*|graduate(?:[- ](?:einstieg|stelle|programm|program))?)\b',
    'Duales Studium': r'\bdual\w* (?:studium|studiengang)\b',
    'Ausbildung': r'\b(?:ausbildung|ausbildungsplatz|azubi)\b',
    'Studentische Hilfskraft': r'\b(?:studentisch\w+ (?:aushilfe|hilfskraft)|hiwi)\b',
    'Minijob': r'\b(?:mini[ -]?job|geringfügig\w* beschäftigung)\b',
    'Freie Mitarbeit': r'\b(?:freiberuflich\w*|selbstständig\w*|honorar\w*|freelanc\w*|frei\w+ (?:mitarbeit|tätigkeit|dozententätigkeit))\b',
    'Zeitarbeit': r'\b(?:zeitarbeit|arbeitnehmerüberlassung|leiharbeit)\b',
    'Volontariat': r'\bvolontariat\b',
}

# An advertised number of home-working days describes a hybrid week.
# A week or month spent abroad has no bearing on the ordinary working model.
_DAYS = r'(?:[1-4](?:\s*-\s*[1-4])?|ein(?:en)?|zwei|drei|vier)'
_WEEK = r'(?:\s*/\s*woche|\s+(?:pro|je|in der) woche)'
_REMOTE_DAYS = (rf'\b{_DAYS}\s+(?:(?:remote|homeoffice)[- ]tage?\b|'
                rf'(?:mobile\s+tage?|tage?(?:{_WEEK})?\s+(?:remote|homeoffice|mobile[sm]? arbeit(?:en)?))\b)')
_REMOTE_REGION = r'(?:innerhalb\s+)?(?:deutschlands?|weltweit|germany)'


def _catalog_work_models(work_model, location, employment):
    if re.search(r'\b(?:widerspruch|widersprüchlich)\b', work_model, re.I):
        return []
    # The dedicated field wins. Location/contract often repeat an explicit
    # arrangement in a short clause, but are weaker evidence when it disagrees.
    sources = [work_model]
    # A copied location such as "Berlin, hybrid" cannot settle an explicitly
    # disputed working model. A blank field can still use a clear location tag.
    if not (re.search(r'\?|\b(?:kein\w*|nicht|no|not|unklar|offen|unbestätigt|ungeklärt|widerspr\w*)\b', work_model, re.I)
            and re.search(r'\b(?:hybrid\w*|remote\w*|homeoffice\w*|mobil\w*|präsenz\w*|vor[- ]ort)\b', work_model, re.I)):
        sources.append('\n'.join((location, employment)))
    for value in sources:
        clauses = _catalog_clauses(value)
        remote_clauses = [clause for clause in clauses if not re.search(
            r'\b(?:wochen|tage?|monate)\s+(?:am stück\s+|zusammenhängend\s+)?(?:vollständig|100\s*%)\s+remote\b', clause, re.I)]
        remote = _catalog_has(remote_clauses, r'\b(?:100\s*%\s*[- ]?\s*(?:remote|homeoffice)|(?:vollständig|voll|komplett|fully|full|weltweit|worldwide)\s+remote|'
                              rf'(?:deutschland(?:weit)?|germany)[- ,]+remote(?!\s+möglich)|remote(?:\s*\(|\s+){_REMOTE_REGION}(?!\w|\s+möglich)|'
                              r'remote\s+oder\s+(?:vor[- ]ort|hybrid|büro)|(?:oder|alternativ) remote\s*$)\b|^(?:remote|fully remote)[. ]*$')
        hybrid = _catalog_has(clauses, r'\bhybrid(?:e[smnrs]?|arbeit|modell)?\b(?![- ]?(?:modell\s+(?:nicht|offen|unklar)|quote|anteil|regel|angaben|schulung|kundenprojekt|im titel))|'
                              r'\b(?:[1-9][0-9]?)\s*%\s*(?:der wochenarbeitszeit\s+)?(?:remote|homeoffice|mobil)|\b(?:teilweise|anteilig(?:e[snr]?)?)\s+(?:remote|homeoffice|mobil)|'
                              rf'{_REMOTE_DAYS}|\b{_DAYS}\s+(?:bürotage?{_WEEK}|homeoffice[- ]tag)\b|\bregelmäßig(?:es)?\s+remote\b')
        mobile = _catalog_has(clauses, r'\bmobil(?:e[smnrs]?)?\s+(?:arbeit(?:en|stage?)?|tage?)\b|\bmobile (?:work(?:ing)?|office)\b|'
                              r'\bhomeoffice\b(?!\s*[- ]?(?:quote|anteil|regelung|ausstattung))|\bheim(?:büro|arbeit)\b|'
                              rf'\bremote\b(?:[- ](?:arbeit\w*|first|freundlich|friendly|option)|\s+(?:{_REMOTE_REGION}\s+)?(?:möglich|nach absprache))|'
                              r'\bortsunabhängig\w*\s+(?:arbeit\w*|homeoffice)|\b(?:anteilig|überwiegend) mobil\b|\bmobil möglich\b')
        onsite_clauses = [clause for clause in clauses if not re.search(
            r'^(?:zunächst|erste[nr]?\s+(?:[\w-]+\s+){1,2}(?:wochen|monate)|onboarding|einarbeitung)\b|'
            r'\b(?:kollegen|die meisten|infrastruktur|optional\w*)\b.*\b(?:vor[- ]ort|onsite|on-site)\b', clause, re.I)]
        onsite = _catalog_has(onsite_clauses, r'\bvor[- ]ort\b(?![- ](?:termine|tage))|\b(?:präsenzarbeit|präsenzunterricht|'
                              r'regelmäßige büroarbeit|ausschließlich im büro|onsite|on-site)\b|^(?:präsenz|im büro)$')
        onsite_option = _catalog_has(onsite_clauses,
            r'\b(?:vor[- ]ort\s+oder\s+(?:remote|hybrid)|(?:100\s*%\s*)?(?:remote|hybrid)\s+oder\s+vor[- ]ort)\b')
        # Presence during travel or onboarding alone describes a condition of
        # a remote job. Established mobile work plus presence describes a mix.
        if onsite and mobile and not (remote or onsite_option):
            hybrid, onsite = True, False
        labels = [label for matched, label in ((remote, 'Remote'), (hybrid, 'Hybrid'),
                  (onsite_option or onsite and not (remote or hybrid), 'Vor Ort'),
                  (mobile and not (remote or hybrid), 'Mobiles Arbeiten')) if matched]
        if labels:
            return labels
    return []


def catalog_metadata(research):
    """Project saved research into filter labels without changing source text."""
    location, employment, hours, work_model = (
        _catalog_text(research.get(field)) for field in ('location', 'employment', 'hours', 'work_model'))
    employment_clauses = _catalog_clauses(employment)
    hours_clauses = _catalog_clauses(hours)
    schedule_types = (('Vollzeit', _FULL_TIME), ('Teilzeit', _PART_TIME))
    schedule = [label for label, expression in schedule_types if _catalog_has(employment_clauses, expression)]
    if not schedule:
        schedule = [label for label, expression in schedule_types if _catalog_has(hours_clauses, expression)]
    employment_types = [label for label, expression in _EMPLOYMENT_TYPES.items()
                        if _catalog_has(employment_clauses, expression)]
    # Hours sometimes include a separate duration statement. Even a qualified
    # duration in the employment field takes precedence over that fallback.
    duration_clauses = employment_clauses
    if not _DURATION_MENTION.search(employment):
        duration_clauses = [clause for clause in hours_clauses if _HOURS_CONTRACT_CLAUSE.search(clause)]
    contract = [label for label, expression in _CONTRACT_DURATION if _catalog_has(duration_clauses, expression)]
    if re.search(r'\bvertrag(?:s(?:art|form|daten))?\s+(?:(?:ist|sind) )?widersprüchlich\b', employment, re.I):
        employment_types, contract = [], []
    elif any(_DURATION_MENTION.search(clause) and re.search(r'\b(?:widerspruch|widersprüchlich\w*)\b', clause, re.I)
             for clause in duration_clauses):
        contract = []
    result = {
        'location': _catalog_locations(location),
        'work_model': _catalog_work_models(work_model, location, employment),
        'employment': employment_types,
        'schedule': schedule,
        'contract': contract,
    }
    return {field: labels or [CATALOG_UNKNOWN] for field, labels in result.items()}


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


def strings(obj, allowed):
    if not isinstance(obj, dict) or set(obj) - set(allowed):
        raise ValueError('Unbekannte Felder; persönliche Felder sind im Recherchevorschlag nicht erlaubt')
    for key, value in obj.items():
        if not isinstance(value, str) or len(value) > 50000 or '\x00' in value:
            raise ValueError(f'Ungültiger Text in {key}')
        if key in ('url', 'match_url', 'metadata_url', 'sources_url', 'deadline_source_url') and value and not valid_url(value):
            raise ValueError(f'Ungültiger http(s)-Link in {key}')
    return obj


def proposal_patch(value, base_version):
    """Shared core constraints for staging, restoring and accepting a proposal."""
    patch = strings(value, RESEARCH)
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


def validate_deadline_patch(patch, sources):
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
        valid_calendar_day(patch[field], field)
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
