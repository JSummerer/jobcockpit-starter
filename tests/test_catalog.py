"""Catalog filters must preserve qualifiers and the original source text."""
import unittest

from job_catalog import catalog_metadata


class CatalogMetadataTests(unittest.TestCase):
    def test_locations_group_aliases_and_preserve_actual_alternatives(self):
        cases = {
            'Frankfurt am Main, Grand Tower': ['Frankfurt am Main'],
            'Frankfurt oder Hamburg': ['Frankfurt am Main', 'Hamburg'],
            'Arbeitsorte: Dinkelsbühl / Walsrode': ['Dinkelsbühl', 'Walsrode'],
            'Arbeitsorte: Berlin, Dinkelsbühl': ['Berlin', 'Dinkelsbühl'],
            'Berlin, CT': ['Berlin, CT'],
            'San José, CA, USA': ['San José, CA, USA'],
            'Berlin, Hamburg': ['Berlin', 'Hamburg'],
            'Vienna, Virginia / Berlin, Connecticut': ['Vienna, Virginia', 'Berlin, Connecticut'],
            'Vienna, Virginia, USA': ['Vienna, Virginia, USA'],
            'Berlin, CT, hybrid': ['Berlin, CT'],
            'São Paulo, SP; employer HQ: Berlin': ['São Paulo, SP'],
            'London (headquarters)': ['Unklar'],
            'HQ: Paris / Berlin': ['Unklar'],
            'Berlin, HQ': ['Unklar'],
            'Office: Berlin / Hamburg': ['Unklar'],
            'Berlin; work location unknown': ['Unklar'],
            'Berlin; Location: Unknown': ['Unklar'],
            'Location Unknown': ['Unklar'],
            'Not Specified': ['Unklar'],
            'Address Pending': ['Unklar'],
            '東京?': ['Unklar'],
            '未定': ['Unklar'],
            '미정': ['Unklar'],
            'Berlin oder Homeoffice; DACH-Kunden': ['Berlin'],
            'Nach Vereinbarung': ['Unklar'],
            'Frankfurt/Oder oder Dinkelsbühl': ['Frankfurt (Oder)', 'Dinkelsbühl'],
            'Raum Frankfurt am Main/Wiesbaden oder 100 % remote; weitere Standorte': ['Frankfurt am Main', 'Wiesbaden'],
            'Deutschland remote; Arbeitgeber Berlin / Hamburg': ['Deutschland'],
            '100 % remote; Deutschland/München-Metadaten': ['Deutschland'],
            'Remote (Deutschland); optionale Büros in Berlin/Hamburg': ['Deutschland'],
            'Offenbach Kaiserlei/Hafen, ausdrücklich nicht Frankfurt': ['Offenbach am Main'],
            'Hessen; konkreter Arbeitsort nicht genannt': ['Hessen'],
            'Büro Frankfurt; konkreter Einsatzort offen': ['Unklar'],
            'Frankfurt / Leipzig; tatsächlicher Einsatzort offen': ['Unklar'],
            'Remote möglich; Teamtreffen in Baden-Württemberg': ['Unklar'],
        }
        for location, expected in cases.items():
            with self.subTest(location=location):
                self.assertEqual(catalog_metadata({'location': location, 'region': 'Legacy Region'})['location'], expected)

    def test_short_place_labels_do_not_require_german_spelling(self):
        for location in ('São Paulo, SP', 'Ho Chi Minh City', 'Ciudad de México', 'Αθήνα',
                         'Київ', '東京', '서울', 'Vienna, Virginia', 'Berlin, Connecticut'):
            with self.subTest(location=location):
                research = {'location': location}
                self.assertEqual(catalog_metadata(research)['location'], [location])
                self.assertEqual(research['location'], location)

    def test_english_place_alternatives_keep_each_qualifier_and_exclude_disputed_lists(self):
        cases = {
            'London or Manchester': ['London', 'Manchester'],
            'London and Manchester': ['London and Manchester'],
            'Brighton and Hove, UK': ['Brighton and Hove, UK'],
            'Location: Brighton and Hove': ['Brighton and Hove'],
            'Remote in Brighton and Hove': ['Brighton and Hove'],
            'Trinidad and Tobago': ['Trinidad and Tobago'],
            'Locations: London and Manchester': ['London', 'Manchester'],
            'Berlin and Hamburg': ['Berlin', 'Hamburg'],
            'London OR Manchester': ['London', 'Manchester'],
            'New York, NY or Boston, MA': ['New York, NY', 'Boston, MA'],
            'Vienna, Virginia, United States': ['Vienna, Virginia, United States'],
            'Berlin, CT, United States of America': ['Berlin, CT, United States of America'],
            'Portland, OR': ['Portland, OR'],
            'Portland, OR or Seattle, WA': ['Portland, OR', 'Seattle, WA'],
            'Portland, OR and Seattle, WA': ['Portland, OR', 'Seattle, WA'],
            'London or remote': ['London'],
            'Remote or London': ['London'],
            'London and not Manchester': ['London'],
            'London, not Manchester or Berlin': ['London'],
            'London, not remote': ['London'],
            'Remote in Berlin or Hamburg': ['Berlin', 'Hamburg'],
            'Not in London or Manchester': ['Unklar'],
            'Remote only, no London or Manchester': ['Unklar'],
            'London or Manchester?': ['Unklar'],
            'Unconfirmed: London or Manchester': ['Unklar'],
            'London or Manchester (not confirmed)': ['Unklar'],
            'HQ: London and Manchester': ['Unklar'],
            'London or Manchester; work location unknown': ['Unklar'],
        }
        for location, expected in cases.items():
            with self.subTest(location=location):
                research = {'location': location}
                self.assertEqual(catalog_metadata(research)['location'], expected)
                self.assertEqual(research['location'], location)

    def test_work_model_keeps_qualifications_and_negations(self):
        cases = {
            'Hybrid nach Einarbeitung': ['Hybrid'],
            'Hybrid after training only': ['Hybrid'],
            'Hybrid working with three office days': ['Hybrid'],
            'Fully remote within the UK': ['Remote'],
            'On site': ['Vor Ort'],
            'On-site only. Hybrid work is not available.': ['Vor Ort'],
            'Fully remote is not possible, but hybrid is available': ['Hybrid'],
            'Hybrid, not fully remote': ['Hybrid'],
            '2 days remote per week': ['Hybrid'],
            'Two days per week remote': ['Hybrid'],
            'On site during training, then one remote day per week': ['Hybrid'],
            'On-site training only': ['Unklar'],
            'On-site visits only': ['Unklar'],
            'Training is on-site': ['Unklar'],
            '2 days remote per week are not guaranteed': ['Unklar'],
            'Hybrid; mehrere zusammenhängende Wochen vollständig remote möglich': ['Hybrid'],
            'Vollständig remote; gelegentliche Kundenbesuche vor Ort': ['Remote'],
            '100 % Remote oder vor Ort': ['Remote', 'Vor Ort'],
            'Remote möglich': ['Mobiles Arbeiten'],
            'Remote innerhalb Deutschlands möglich': ['Mobiles Arbeiten'],
            '100 % Homeoffice': ['Remote'],
            'Home-Office möglich': ['Mobiles Arbeiten'],
            '100 % remote nicht garantiert': ['Unklar'],
            'Hybrid? Noch offen.': ['Unklar'],
            'No hybrid or home office': ['Unklar'],
            'Präsenz; keine Remotezusage': ['Vor Ort'],
            '3 Tage Büro / 2 Tage remote': ['Hybrid'],
            'Drei Remote-Tage pro Woche': ['Hybrid'],
            'Zwei Tage/Woche Homeoffice': ['Hybrid'],
            'Bis 50 % der Wochenarbeitszeit mobil': ['Hybrid'],
            'Flexible und mobile Arbeitszeiten': ['Unklar'],
            'Mobiles Arbeiten möglich; Infrastruktur vor Ort': ['Mobiles Arbeiten'],
            'Flexible Arbeit; mobiles Arbeiten nicht ausdrücklich zugesagt': ['Unklar'],
            'Remote-friendly mit optionalen Onsite-Tagen, Quote offen': ['Mobiles Arbeiten'],
            'Vor Ort; keine Remote-Zusage': ['Vor Ort'],
            'Vor Ort; hybrides Arbeiten ist ausgeschlossen': ['Vor Ort'],
            'Remote-/Hybridmodell nicht genannt': ['Unklar'],
            'Kein Remote/Hybrid': ['Unklar'],
            'Büro beschrieben; Hybrid/Remote nicht ausdrücklich genannt': ['Unklar'],
            'Mobiles Arbeiten nur allgemeiner, rollenabhängiger Benefit': ['Unklar'],
            'Hybride Kundenprojekte; Arbeitgeber-FAQ nennt Remote': ['Unklar'],
            'Arbeitgeber-FAQ: 100 % Remote': ['Unklar'],
            'Erste zwölf Wochen zwingend vor Ort; anschließende Remote-Regel unbekannt': ['Unklar'],
            'Widerspruch: 100% remote, Benefits nennen Präsenz': ['Unklar'],
        }
        for work_model, expected in cases.items():
            with self.subTest(work_model=work_model):
                self.assertEqual(catalog_metadata({'work_model': work_model})['work_model'], expected)

    def test_source_precedence_for_work_model(self):
        for work_model, expected in [('', ['Hybrid']), ('Hybrid nicht bestätigt', ['Unklar']),
                                     ('100 % Homeoffice', ['Remote'])]:
            with self.subTest(work_model=work_model):
                self.assertEqual(catalog_metadata({'work_model': work_model,
                                                     'location': 'Berlin; hybrid'})['work_model'], expected)

    def test_location_and_model_can_have_different_certainty(self):
        for location, place in [('Berlin (hybrid?)', 'Berlin'), ('Berlin, CT, hybrid?', 'Berlin, CT')]:
            with self.subTest(location=location):
                labels = catalog_metadata({'location': location})
                self.assertEqual(labels['location'], [place])
                self.assertEqual(labels['work_model'], ['Unklar'])

    def test_uncertain_model_or_unrelated_mention_cannot_be_confirmed_by_location_tag(self):
        for work_model in (
                'Fully remote is not possible', 'Fully remote work is not permitted.',
                'Hybrid is unavailable', 'Hybrid not promised', 'Hybrid is not an option',
                'Hybrid is unclear', 'Hybrid work is not available', 'Hybrid working is not offered',
                'Hybrid model not guaranteed', 'Hybrid work isn’t confirmed', 'Unknown',
                'Hybrid work may not be available', 'Unclear if hybrid work will be offered',
                'Hybrid cloud infrastructure', 'Hybrid training only', 'Team FAQ: Hybrid for most jobs'):
            for location in ('', 'Berlin; hybrid'):
                with self.subTest(work_model=work_model, location=location):
                    research = {'work_model': work_model, 'location': location}
                    self.assertEqual(catalog_metadata(research)['work_model'], ['Unklar'])
                    self.assertEqual(research, {'work_model': work_model, 'location': location})

    def test_job_type_schedule_and_duration_remain_independent(self):
        cases = (
            ('Trainee, Vollzeit, 18 Monate; unbefristet', '', ['Trainee'], ['Vollzeit'], ['Unbefristet']),
            ('Full-time permanent', '', ['Unklar'], ['Vollzeit'], ['Unbefristet']),
            ('Permanent, part-time', '', ['Unklar'], ['Teilzeit'], ['Unbefristet']),
            ('Permanent residence required', '', ['Unklar'], ['Unklar'], ['Unklar']),
            ('Part-time only. Full-time work is not available.', '', ['Unklar'], ['Teilzeit'], ['Unklar']),
            ('Fixed term. Permanent contract not possible.', '', ['Unklar'], ['Unklar'], ['Befristet']),
            ('Voll-/Teilzeit; Vertragsdauer offen', '', ['Unklar'], ['Vollzeit', 'Teilzeit'], ['Unklar']),
            ('Werkstudium / Praktikum', 'Teilzeit; Wochenstunden offen', ['Werkstudium', 'Praktikum'], ['Teilzeit'], ['Unklar']),
            ('Festanstellung; Laufzeit offen', '38 Stunden/Woche', ['Reguläre Stelle'], ['Unklar'], ['Unklar']),
            ('Pflichtpraktikum; keine reguläre Vollzeitstelle', '', ['Praktikum'], ['Unklar'], ['Unklar']),
            ('Freiberufliche Dozentur; keine Anstellung', '', ['Freie Mitarbeit'], ['Unklar'], ['Unklar']),
            ('Vollzeit; Teilzeit nur allgemeiner Benefit', '', ['Unklar'], ['Vollzeit'], ['Unklar']),
            ('Reguläre Anstellung; Vollzeit sekundär bestätigt', '', ['Reguläre Stelle'], ['Unklar'], ['Unklar']),
            ('Arbeitsumfang offen', 'Portal-Metadaten nennen Vollzeit', ['Unklar'], ['Unklar'], ['Unklar']),
            ('Graduate-Stelle; Vollzeit auf mehreren Jobportalen', '', ['Trainee'], ['Unklar'], ['Unklar']),
            ('Werkstudent; reguläre Teilzeit offen', '', ['Werkstudium'], ['Unklar'], ['Unklar']),
            ('Arbeitsumfang offen', '30 Urlaubstage bei Vollzeit', ['Unklar'], ['Unklar'], ['Unklar']),
            ('Interne Teilzeitrolle', '', ['Unklar'], ['Teilzeit'], ['Unklar']),
            ('', '10 h/Woche; befristet bis 2027', ['Unklar'], ['Unklar'], ['Befristet']),
            ('Werkstudent', 'Teilzeit möglich, befristet bis 2027', ['Werkstudium'], ['Teilzeit'], ['Befristet']),
            ('Festanstellung; unbefristet', 'Teilzeit; befristet bis 2027', ['Reguläre Stelle'], ['Teilzeit'], ['Unbefristet']),
            ('Trainee; Vertragsdauer nicht bestätigt', 'Teilzeit; befristet bis 2027', ['Trainee'], ['Teilzeit'], ['Unklar']),
            ('Trainee; unbefristet nur laut Stepstone', 'Teilzeit; befristet bis 2027', ['Trainee'], ['Teilzeit'], ['Unklar']),
            ('Trainee; Vertragsdauer widersprüchlich', '10 h/Woche; unbefristet', ['Trainee'], ['Unklar'], ['Unklar']),
            ('Trainee; widersprüchliche Vertragsdauer: befristet oder unbefristet', '10 h/Woche; unbefristet', ['Trainee'], ['Unklar'], ['Unklar']),
            ('', 'Teilzeit nicht zugesagt; unbefristeter Arbeitsvertrag', ['Unklar'], ['Unklar'], ['Unbefristet']),
            ('', '10 h/Woche; laut Stepstone befristet', ['Unklar'], ['Unklar'], ['Unklar']),
            ('', 'Befristete Arbeitszeitreduzierung auf 10 h/Woche', ['Unklar'], ['Unklar'], ['Unklar']),
        )
        for employment, hours, expected_type, expected_schedule, expected_contract in cases:
            with self.subTest(employment=employment, hours=hours):
                research = {'employment': employment, 'hours': hours}
                derived = catalog_metadata(research)
                self.assertEqual((derived['employment'], derived['schedule'], derived['contract']),
                                 (expected_type, expected_schedule, expected_contract))
                self.assertEqual(research, {'employment': employment, 'hours': hours})
