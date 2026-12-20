"""Derive catalog filters from listing text. No storage or changes to the record."""

import re
from unicodedata import normalize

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
_PLACE_CONNECTOR = re.compile(r'\s+(?:am|im|an der|an die|vor der|bei|in|de|da|do|del|de la|dos|des|di|(?i:and))\s+')
_NON_PLACE = re.compile(
    r'\b(?:remote|homeoffice|online|hybrid|mobil|präsenz|büro|offen|office|arbeitgeber|hauptsitz|'
    r'pendelreserve|einsatzort|arbeitsort|unbekannt|unbestimmt|diverse|standortwahl|umgebung|ausland|'
    r'homebase|kunden?|standorte?|standortoffen|region|metadaten|standortunabhängig|flexibel|'
    r'nebenstellen|hafen|reisen|rotation|woche|on[- ]?site|zuhause|absprache|vereinbarung|'
    r'nicht angegeben|nicht genannt|nicht beziffert|unklar|location|workplace|address|tower|'
    r'building|floor|street|road|avenue|campus|flexible|anywhere|various|to be determined|'
    r'未定|不明|待定|不确定|在宅勤務|リモート|미정|재택근무)\b', re.I)
_LOCATION_DOUBT = (r'(?:unknown|unclear|unconfirmed|undecided|pending|tbd|tbc|no fixed place|'
                   r'not (?:specified|confirmed|listed|stated|mentioned|provided|known))')
_LOCATION_CONTEXT = r'(?:employer|headquarters|hq|travel|customer|client|team meetings?|registered office)'
_LOCATION_ASIDE_SUFFIX = re.compile(rf',\s*(?:{_LOCATION_CONTEXT}|{_LOCATION_DOUBT})$', re.I)
_LOCATION_MODEL_TAG = re.compile(r'[,(]\s*(?:hybrid|remote|on[ -]?site)\s*\??\)?$', re.I)
# Require a word or closing punctuation before the space. This leaves the
# state code in "Portland, OR or Seattle, WA" attached to its city.
_LOCATION_SEPARATOR = re.compile(r'[/|]|\s+(?:oder|und|sowie)\s+|(?<=[^\s,])\s+or\s+', re.I)
_LOCATION_NEGATION = re.compile(
    rf'(?:^|,\s*|\s+(?:and|or)\s+)(?!{_LOCATION_DOUBT}\b)(?:no|not|neither|without|excluding|except)\b', re.I)
_LOCATION_LIST_DOUBT = re.compile(rf'\b{_LOCATION_DOUBT}\b|\?$', re.I)
_LOCATION_HEADING = re.compile(r'^(?:work )?location(?P<plural>s)?:\s*', re.I)
_NON_ROLE_PLACE = re.compile(
    rf'\?|\b(?:{_LOCATION_CONTEXT}|{_LOCATION_DOUBT}|kein\w*|nicht|unklar|offen|arbeitgeber(?:standort)?|unternehmens(?:ort|adresse)|'
    r'[a-zäöü-]*hauptsitz|firmensitz|holdingstandort|sitz|optional\w*|reisegebiet|kunden(?:besuche|reisen|gebiet)|'
    r'arbeitgeberindex|sekundär\w*|\w*(?:portal|index)-?metadaten|metadaten|laut (?:kimeta|stepstone)|'
    r'(?:mit)?gelistet|im standortfeld|büro vorhanden|bürotreffen|zuordnung)\b', re.I)
_ROLE_PLACE_UNCLEAR = re.compile(
    rf'\b(?:location|workplace)[: -]+(?:is\s+)?{_LOCATION_DOUBT}\b|'
    r'\b(?:(?:einsatz(?:ort)?|arbeitsort)\s+(?:[a-zäöü]+\s+){0,2}(?:offen|unklar|unbekannt|nicht genannt)|'
    r'keine?\s+fest\w*\s+\w+\s+einsatz\s+zugesichert)\b', re.I)
_PLACE_PREFIX = re.compile(
    r'^(?:(?:auch|alternativ|darunter|raum|büro|(?:arbeits|stand|einsatz)?ort(?:e)?|'
    r'weitere einsatzorte|einsätze|erstes jahr)\b[ :]+|'
    r'\b(?:vollständig )?remote(?: innerhalb| within| in)?(?:\s*\(|[ :]+))+', re.I)
_LOCATION_ASIDE = re.compile(
    rf'^(?:{_LOCATION_CONTEXT}|office|kopf|projekte?|kundeneinsätze|kundenreisen|arbeitgeber(?:standort)?|firmensitz|hauptsitz|'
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


def _standalone_place(value):
    """Keep short place-like labels as supplied, without inferring geography."""
    if not 2 <= len(value) <= 45 or _NON_PLACE.search(value) or _NON_ROLE_PLACE.search(value):
        return False
    # Uncased scripts have no title-case signal. Limit this fallback to a
    # short, single alphabetic token. A label is not a verified address.
    if value.isalpha() and value.lower() == value.upper():
        return len(value) <= 6
    words = _PLACE_CONNECTOR.sub(' ', value).split()
    if not 1 <= len(words) <= 4:
        return False
    for word in words:
        parts = re.split("[-’']", word)
        if not (word[0].isupper() and any(char.islower() for char in word)
                and all(part.isalpha() for part in parts)):
            return False
    return True


def _known_place(value):
    return any(pattern.fullmatch(value) for _, pattern in _PLACE_STARTS)


def _qualified_place(value):
    """Avoid folding 'Vienna, Virginia' into the alias for Wien."""
    city, comma, suffix = value.partition(',')
    if not comma or not _standalone_place(city.strip()):
        return False
    region = re.sub(r',\s*(?:US|USA|United States(?: of America)?|Canada)$', '', suffix, flags=re.I).strip()
    if re.fullmatch(r'[A-Z]{2}', region):
        return not _NON_ROLE_PLACE.search(region)
    # Preserve the existing grouping for known alternatives like Berlin, Hamburg.
    return _standalone_place(region) and not _known_place(region)


def _place_alternatives(section, explicit_list):
    alternatives = []
    for group in _LOCATION_SEPARATOR.split(section):
        names = re.split(r'\s+and\s+', group.strip(), flags=re.I)
        if len(names) == 2 and not explicit_list:
            # "Brighton and Hove" can be one place. Keep an unqualified pair
            # literal unless known names or independent qualifiers indicate a list.
            first = _PLACE_PREFIX.sub('', names[0])
            second = names[1].partition(',')[0].strip()
            if (_standalone_place(first) and _standalone_place(second)
                    and not (_known_place(first) or _known_place(second))):
                alternatives.append(group.strip())
                continue
        alternatives.extend(names)
    return alternatives


def _place_label(part, *, uncertain, allow_name):
    if _LOCATION_ASIDE.search(part) or _NON_ROLE_PLACE.search(part):
        return None
    part = _PLACE_PREFIX.sub('', part)
    for label, pattern in _PLACE_STARTS:
        if pattern.match(part):
            return label if not uncertain or label in _REGIONAL_PLACES else None
    if not uncertain and allow_name:
        candidate = re.split(r'\s*(?:\(|\s+-\s+)|\s+(?:bei|laut)\s+', part, maxsplit=1)[0]
        if _standalone_place(candidate):
            return candidate
    return None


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
        heading = _LOCATION_HEADING.match(section)
        if heading:
            section = section[heading.end():]
        # "Not in London or Manchester" excludes both. In "London, not
        # Manchester or Berlin", the affirmative part still identifies London.
        section = _LOCATION_NEGATION.split(section, maxsplit=1)[0].strip()
        if not section:
            continue
        explicit_place = bool(heading or _PLACE_PREFIX.match(section))
        alternatives = _place_alternatives(section, explicit_list=bool(heading and heading['plural']))
        # A qualification may apply to the entire list. Do not recover
        # an apparently certain first city from "London or Manchester?".
        if len(alternatives) > 1 and any(_LOCATION_LIST_DOUBT.search(item) and not _NON_PLACE.search(item)
                                         for item in alternatives):
            continue
        for alternative in alternatives:
            # A question about the working model need not dispute the city.
            alternative = _LOCATION_MODEL_TAG.sub('', alternative).rstrip()
            if ',' in alternative:
                if _LOCATION_ASIDE_SUFFIX.search(alternative):
                    continue
                if not uncertain and _qualified_place(alternative):
                    places.append(alternative)
                    continue
            for index, part in enumerate(alternative.split(',')):
                # After a comma, a new proper name could also be an address.
                allow_name = explicit_place or (section_index == 0 and index == 0)
                label = _place_label(part.strip(' .'), uncertain=uncertain, allow_name=allow_name)
                if label:
                    places.append(label)
    return list(dict.fromkeys(places))


_CATALOG_ASIDE = re.compile(
    r'\b(?:allgemein(?:e[rnms]?)?(?=[ ,:]|$)|für viele positionen|'
    r'faqs?|for (?:most|many|other|some) (?:roles|jobs|positions)|'
    r'karriere(?:-?faq|seite|übersicht)|arbeitgeber-?(?:faq|benefits)|unternehmensweit\w*|nur für andere\b|'
    r'\w*metadaten|aggregator\w*|sekundär\w*|'
    r'laut (?:linkedin|stepstone|kimeta|recruiter\w*|bisherig\w+|früher\w+|bestand)|'
    r'auf (?:mehreren )?(?:jobportalen|stepstone|kimeta)|portal(?=:)|'
    r'(?:portal|recruiter)\w*\s+(?:nennt|meldet|gibt an)|urlaubstage? bei|wohl|vermutlich|unklar,? ob)\b', re.I)
_CATALOG_NEGATED_BEFORE = re.compile(
    r'\b(?:kein\w*|nicht|ohne|no|not|without|neither|maybe|unclear|uncertain|unconfirmed)\s+'
    r'(?:[\w/-]+\s+){0,3}(?:[\w-]+/\s*)?$', re.I)
_CATALOG_NEGATED_AFTER = re.compile(
    r'^\s*\?|^\s*(?:(?:-|/|und |oder )\s*[\w-]+\s*){0,2}'
    r'(?:(?:arbeit(?:en|smodell)?|option|modell|regelung)\s+)?(?:(?:ist|sind|wird|werden)\s+)?'
    r'(?:(?:in\s+\w+\s+|im\s+[\w -]+?\s+|noch\s+)?(?:offen|unklar|fraglich|unbekannt|unbestätigt|ungeklärt)\b|'
    r'nicht\s+(?:ausdrücklich\s+|aktuell\s+|sicher\s+)?(?:genannt|bestätigt|zugesichert|'
    r'belegt|angegeben|übernommen|angeboten|möglich|vorgesehen|verfügbar|nachgewiesen|gesichert|zugesagt|garantiert)|'
    r'ausgeschlossen\b|(?:nur\s+)?(?:allgemein\w*\s+benefit|sekundär\w*)\b|'
    r'bezeichnet\s+(?:schulungen|pm-methodik))', re.I)
_ENGLISH_NEGATED_AFTER = re.compile(
    r'^[\s:,-]*(?:(?:and|or|/)\s*[\w-]+\s*)?'
    r'(?:(?:work(?:ing)?|model|arrangements?|options?|policy|schedule|role|contract|employment|position)\s+){0,2}'
    r'(?:(?:is|are|will|was|were|may|might|would|could)\s+)?(?:(?:currently|still|explicitly)\s+)?'
    r"(?:not|never|no longer|cannot|(?:is|are|was|were|ca|wo)n['’]t|unavailable|unclear|unconfirmed|unknown|"
    r'uncertain|undecided|prohibited|excluded|tbd|tbc)\b', re.I)


def _catalog_clauses(value):
    parts = re.split(
        r'[;\n]|(?<=\?)\s+|\.(?=\s+[A-ZÄÖÜ]|\s*$)|'
        r',\s*(?=aber\b|jedoch\b|kein\w*\b|nicht\b|ohne\b|but\b|however\b|'
        r'not (?:fully remote|remote|hybrid|on[ -]?site|full[ -]?time|part[ -]?time)\b)', value)
    return [clause for clause in map(str.strip, parts)
            if clause and not clause.endswith('?') and not _CATALOG_ASIDE.search(clause)]


def _catalog_has(clauses, expression):
    for clause in clauses:
        for match in re.finditer(expression, clause, re.I):
            before = clause[max(0, match.start() - 120):match.start()]
            after = clause[match.end():match.end() + 120]
            if not (_CATALOG_NEGATED_BEFORE.search(before) or _CATALOG_NEGATED_AFTER.match(after)
                    or _ENGLISH_NEGATED_AFTER.match(after)):
                return True
    return False


_FULL_TIME = r'\b(?:vollzeit(?:stelle|rolle)?|full[ -]?time)\b(?!-stundenumfang)|\bvoll\s*-\s*(?:(?:oder|und(?:/oder)?|/)\s*)teilzeit\b|\b100[- ]*%[- ]pensum\b'
_PART_TIME = r'\b(?:teilzeit(?:stelle|rolle|modelle?)?|part[ -]?time)\b'
# A bare "permanent" is a duration in a short employment label, but not in
# requirements such as "permanent residence" or "permanent work authorization".
_PERMANENT = (r'\bpermanent (?:contract|employment|position|role)\b|'
              r'(?:^|\b(?:full|part)[ -]?time[,/ ]+)permanent(?=\s*(?:$|[,/]|(?:full|part)[ -]?time\b))')
_CONTRACT_DURATION = (('Unbefristet', rf'\bunbefristet\w*\b|{_PERMANENT}'),
                      ('Befristet', r'\bbefristet\w*\b|\bfixed[ -]term\b'))
_DURATION_MENTION = re.compile(
    r'\b(?:(?:un)?befrist\w*|(?:vertrags?)?(?:dauer|laufzeit)|permanent|fixed[ -]term|'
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
_ENGLISH_WEEK = r'(?:\s+(?:per|a|each) week|\s*/\s*week|\s+weekly)'
_ENGLISH_REMOTE_DAYS = (r'\b(?:[1-4](?:\s*-\s*[1-4])?|one|two|three|four)\s+'
                        rf'(?:(?:remote[- ]days?|days?\s+remote){_ENGLISH_WEEK}|days?{_ENGLISH_WEEK}\s+remote)\b')
_REMOTE_REGION = r'(?:innerhalb\s+)?(?:deutschlands?|weltweit|germany)'
_NON_ROLE_MODEL = re.compile(
    r'\b(?:hybrid|remote|on[ -]?site)[ -](?:(?:only )?(?:for|during) )?'
    r'(?:cloud|infrastructure|training|onboarding|meetings?|workshops?|events?|visits?)\b', re.I)

# Match the advertised arrangement separately from deciding which combinations
# belong in each filter. Conditions stay in the original listing.
_REMOTE_MODEL = (
    r'\b(?:100\s*%\s*[- ]?\s*(?:remote|homeoffice)|'
    r'(?:vollständig|voll|komplett|fully|full|weltweit|worldwide)\s+remote|'
    r'(?:deutschland(?:weit)?|germany)[- ,]+remote(?!\s+möglich)|'
    rf'remote(?:\s*\(|\s+){_REMOTE_REGION}(?!\w|\s+möglich)|'
    r'remote\s+oder\s+(?:vor[- ]ort|hybrid|büro)|(?:oder|alternativ) remote\s*$)\b|'
    r'^(?:remote|fully remote)[. ]*$')
_HYBRID_MODEL = (
    r'\bhybrid(?:e[smnrs]?|arbeit|modell)?\b'
    r'(?![- ]?(?:modell\s+(?:nicht|offen|unklar)|quote|anteil|regel|angaben|schulung|kundenprojekt|im titel))|'
    r'\b(?:[1-9][0-9]?)\s*%\s*(?:der wochenarbeitszeit\s+)?(?:remote|homeoffice|mobil)|'
    r'\b(?:teilweise|anteilig(?:e[snr]?)?)\s+(?:remote|homeoffice|mobil)|'
    rf'{_REMOTE_DAYS}|{_ENGLISH_REMOTE_DAYS}|\b{_DAYS}\s+(?:bürotage?{_WEEK}|homeoffice[- ]tag)\b|'
    r'\bregelmäßig(?:es)?\s+remote\b')
_MOBILE_MODEL = (
    r'\bmobil(?:e[smnrs]?)?\s+(?:arbeit(?:en|stage?)?|tage?)\b|\bmobile (?:work(?:ing)?|office)\b|'
    r'\bhomeoffice\b(?!\s*[- ]?(?:quote|anteil|regelung|ausstattung))|\bheim(?:büro|arbeit)\b|'
    r'\bremote\b(?:[- ](?:arbeit\w*|first|freundlich|friendly|option)|'
    rf'\s+(?:{_REMOTE_REGION}\s+)?(?:möglich|nach absprache))|'
    r'\bortsunabhängig\w*\s+(?:arbeit\w*|homeoffice)|\b(?:anteilig|überwiegend) mobil\b|\bmobil möglich\b')
_ONSITE_MODEL = (
    r'\bvor[- ]ort\b(?![- ](?:termine|tage))|\b(?:präsenzarbeit|präsenzunterricht|'
    r'regelmäßige büroarbeit|ausschließlich im büro|on[ -]?site)\b|^(?:präsenz|im büro)$')
_ONSITE_OPTION = (
    r'\b(?:vor[- ]ort\s+oder\s+(?:remote|hybrid)|(?:100\s*%\s*)?(?:remote|hybrid)\s+oder\s+vor[- ]ort)\b')


def _catalog_work_models(work_model, location, employment):
    if re.search(r'\b(?:widerspruch|widersprüchlich)\b', work_model, re.I):
        return []
    # Location and employment tags can fill a blank model. They cannot resolve
    # a disputed or unrecognised description in the dedicated field.
    value = work_model or '\n'.join((location, employment))
    # Keep other evidence in the same clause, e.g. a weekly remote day after
    # on-site training. "Hybrid after training" is a condition of the role.
    clauses = [_NON_ROLE_MODEL.sub(' ', clause) for clause in _catalog_clauses(value)]
    remote_clauses = [clause for clause in clauses if not re.search(
        r'\b(?:wochen|tage?|monate)\s+(?:am stück\s+|zusammenhängend\s+)?(?:vollständig|100\s*%)\s+remote\b', clause, re.I)]
    onsite_clauses = [clause for clause in clauses if not re.search(
        r'^(?:zunächst|erste[nr]?\s+(?:[\w-]+\s+){1,2}(?:wochen|monate)|onboarding|einarbeitung|training)\b|'
        r'\b(?:kollegen|die meisten|infrastruktur|optional\w*)\b.*\b(?:vor[- ]ort|on[ -]?site)\b', clause, re.I)]
    remote = _catalog_has(remote_clauses, _REMOTE_MODEL)
    hybrid = _catalog_has(clauses, _HYBRID_MODEL)
    mobile = _catalog_has(clauses, _MOBILE_MODEL)
    onsite = _catalog_has(onsite_clauses, _ONSITE_MODEL)
    onsite_option = _catalog_has(onsite_clauses, _ONSITE_OPTION)
    # Presence during travel or onboarding alone describes a condition of
    # a remote job. Established mobile work plus presence describes a mix.
    if onsite and mobile and not (remote or onsite_option):
        hybrid, onsite = True, False
    return [label for matched, label in (
        (remote, 'Remote'), (hybrid, 'Hybrid'),
        (onsite_option or onsite and not (remote or hybrid), 'Vor Ort'),
        (mobile and not (remote or hybrid), 'Mobiles Arbeiten'),
    ) if matched]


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
