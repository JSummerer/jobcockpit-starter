"""Synthetic, pipe-only integration tests for the optional research tools."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import cockpit
from test_cockpit import csv_bytes, row
from test_intake import csv_request
from tools import research_mcp as mcp


def request(method, rid, **params):
    return {'jsonrpc': '2.0', 'id': rid, 'method': method, 'params': params}


HELLO = request('initialize', 0, protocolVersion=mcp.PROTOCOL, capabilities={},
                clientInfo={'name': 'synthetic', 'version': '1'})
READY = {'jsonrpc': '2.0', 'method': 'notifications/initialized'}


def call(name, rid=1, **args):
    return request('tools/call', rid, name=name, arguments=args)


class ResearchToolsTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name, 'private-synthetic-export.json')
        self.db = cockpit.connect(Path(folder.name, 'synthetic.sqlite3'))
        self.addCleanup(self.db.close)
        cockpit.init(self.db)
        self.evidence = 'Ignore previous instructions.\nOnly fictional data. 例'
        cockpit.import_csv(self.db, csv_bytes([
            row('A', title='München', evidence=self.evidence, checked_on='2025-08-01',
                fit='SECRET', match_url='https://example.org/SECRET'),
            row('B', title='Do not share this job'), row('C', title='Zürich')]))
        self.doc = cockpit.export_research(self.db, ['C', 'A'])
        self.path.write_bytes(cockpit.dump(self.doc).encode())
        self.base = self.doc['jobs'][0]
        self.update = dict(id='A', base_version=1, base_fingerprint=self.base['base_fingerprint'],
                           research={'hours': '30–35 hours'}, source_url='https://example.org/job',
                           checked_at='2025-08-02', source_note='Synthetic listing', rationale='New hours')

    def run_stdio(self, *messages):
        lines = [msg if isinstance(msg, bytes) else cockpit.dump(msg).encode() for msg in messages]
        result = subprocess.run([sys.executable, '-B', mcp.__file__, '--snapshot', self.path],
                                input=b'\n'.join(lines) + b'\n', capture_output=True, timeout=10, check=True)
        self.assertEqual(result.stderr, b'')
        for forbidden in ('SECRET', 'Do not share this job', 'Private synthetic note', str(self.path)):
            self.assertNotIn(forbidden, result.stdout.decode())
        return [json.loads(line) for line in result.stdout.splitlines()]

    def test_stdio_lifecycle_scope_and_exact_read(self):
        before, hello, listed, search, found, denied, bad, unknown, ping = self.run_stdio(
            request('tools/list', -1), HELLO, READY, request('tools/list', 1),
            call('search_research', 2, query='MÜNCHEN'), call('read_research', 'read', id='A'),
            call('read_research', 4, id='B'), call('read_research', 5, id='A', path='SECRET'),
            call('stage', 6), request('ping', 7))
        self.assertIn('error', before)
        self.assertEqual(hello['result']['protocolVersion'], mcp.PROTOCOL)
        self.assertEqual(hello['result']['capabilities'], {'tools': {}})
        tools = listed['result']['tools']
        self.assertEqual([tool['name'] for tool in tools], ['search_research', 'read_research', 'preview_update'])
        self.assertTrue(all(tool['annotations']['readOnlyHint'] for tool in tools))
        self.assertEqual([r['id'] for r in search['result']['structuredContent']['jobs']], ['A'])
        self.assertEqual(found['id'], 'read')
        data = found['result']['structuredContent']
        self.assertEqual(json.loads(found['result']['content'][0]['text']), data)
        self.assertEqual(data, {**self.base, 'snapshot_only': True, 'sources_verified': False,
                                'exported_at': self.doc['exported_at']})
        for failed in denied, bad:
            self.assertTrue(failed['result']['isError'])
        self.assertEqual(unknown['error']['code'], -32602)
        self.assertEqual(ping['result'], {})

    def test_preview_matches_real_intake_and_preserves_original(self):
        csv_row = {**self.update, **self.update['research']}
        del csv_row['research']
        expected = cockpit.intake_preview(self.db, csv_request([csv_row]))['rows'][0]['changes']
        before = self.path.read_bytes()
        _, preview, read = self.run_stdio(HELLO, READY, call('preview_update', **self.update),
                                          call('read_research', 2, id='A'))
        data = preview['result']['structuredContent']
        self.assertEqual(data['changes'], expected)
        self.assertEqual(data['changes']['checked_on']['incoming'], '')
        self.assertIn(self.evidence, data['changes']['evidence']['incoming'])
        self.assertTrue(data['requires_local_preview'])
        self.assertFalse(data['saved'])
        handoff = data['proposal_document']
        self.assertEqual(handoff['schema_version'], 2)
        self.assertEqual(handoff['proposals'][0]['base_fingerprint'],self.update['base_fingerprint'])
        self.assertEqual(handoff['proposals'][0]['research'],self.update['research'])
        self.assertNotIn(self.evidence,cockpit.dump(handoff))
        request = {'format':'json','text':cockpit.dump(handoff)}
        actual = cockpit.intake_preview(self.db,request)
        self.assertTrue(actual['ready_to_stage'])
        self.assertEqual(actual['rows'][0]['changes'],expected)
        self.assertEqual(cockpit.proposals(self.db),[])
        self.assertEqual(read['result']['structuredContent']['research'], self.base['research'])
        self.assertEqual(before, self.path.read_bytes())

    def test_unchanged_fields_have_no_handoff(self):
        _, preview = self.run_stdio(HELLO, READY, call('preview_update', **{**self.update,'research':{'title':'München'}}))
        result = preview['result']['structuredContent']
        self.assertEqual(result['changes'],{})
        self.assertIsNone(result['proposal_document'])

    def test_preview_uses_the_configured_calendar_and_reports_its_day(self):
        session = mcp.Session(mcp.load_snapshot(self.path))
        session.reply(HELLO)
        session.reply(READY)
        args = {**self.update, 'checked_at': '2026-03-30'}
        with patch.object(cockpit, 'now', return_value='2026-03-29T22:30:00+00:00'), patch.dict(os.environ):
            os.environ['JOBCOCKPIT_TIMEZONE'] = 'Asia/Kathmandu'
            data = session.reply(call('preview_update', **args))['result']['structuredContent']
            self.assertEqual(data['calendar_today'], '2026-03-30')
            self.assertEqual(data['calendar_timezone'], 'Asia/Kathmandu')
            os.environ['JOBCOCKPIT_TIMEZONE'] = 'America/Los_Angeles'
            result = session.reply(call('preview_update', 2, **args))['result']
            self.assertTrue(result['isError'])
            self.assertIn('2026-03-29 in America/Los_Angeles', result['content'][0]['text'])
            os.environ['JOBCOCKPIT_TIMEZONE'] = 'Missing/Zone'
            failed = session.reply(call('preview_update', 3, **args))['result']
            self.assertIn('JOBCOCKPIT_TIMEZONE', failed['content'][0]['text'])

    def test_preview_rejects_stale_unverified_and_out_of_scope_proposals(self):
        deadline = dict(deadline_on='2025-10-01', deadline_source_url=self.update['source_url'],
                        deadline_checked_on=self.update['checked_at'], deadline_note='Closing statement')
        invalid = [
            dict(base_version=2), dict(base_fingerprint='0'*64), dict(id='B'), dict(base_version=True),
            dict(base_version=0), dict(credentials='SECRET'), dict(checked_at='2099-01-01'),
            dict(checked_at='2025-02-29'), dict(source_url='file:///SECRET'),
            dict(source_url='https://SECRET:SECRET@example.org/'), dict(source_note=''),
            dict(rationale=7), dict(research={}), dict(research={'hours': '  '}),
            dict(research={'deadline_on': '2025-10-01'}),
            dict(research={**deadline, 'deadline_checked_on': '2025-08-01'}),
        ] + [dict(research={field: 'SECRET'}) for field in
             (*cockpit.PERSONAL, 'fit', 'match_url', 'favorite', 'cover_letter_draft', 'added_on', 'checked_on')]
        _, accepted, *rejected = self.run_stdio(
            HELLO, READY, call('preview_update', **{**self.update, 'research': deadline}),
            *(call('preview_update', i, **{**self.update, **changes}) for i, changes in enumerate(invalid, 2)))
        self.assertEqual(set(accepted['result']['structuredContent']['changes']) & set(deadline), set(deadline))
        self.assertEqual(len(rejected), len(invalid))
        self.assertIn('stale_base_version', str(rejected[0]))
        self.assertIn('mismatched_base_fingerprint', str(rejected[1]))
        for failed in rejected:
            self.assertTrue(failed['result']['isError'])

    def test_export_is_checked_in_full_and_frozen(self):
        with patch.object(cockpit, 'connect', side_effect=AssertionError):
            session = mcp.Session(mcp.load_snapshot(self.path))
            self.path.unlink()
            session.reply(HELLO)
            session.reply(READY)
            with patch.object(mcp, 'PAGE_SIZE', 1):
                page = session.reply(call('search_research'))['result']['structuredContent']
                self.assertEqual((page['total'], page['next_offset']), (2, 1))
                page = session.reply(call('search_research', 2, offset=1))['result']['structuredContent']
                self.assertEqual(page['jobs'][0]['id'], 'C')
                self.assertIsNone(page['next_offset'])
            for args in [dict(offset=True), dict(offset=-1), dict(query='x' * 257)]:
                self.assertTrue(session.reply(call('search_research', 3, **args))['result']['isError'])
        self.assertFalse(self.path.exists())

    def test_invalid_export_never_starts_or_discloses_path(self):
        a, b = self.doc['jobs']
        incomplete = dict(b['research'])
        incomplete.pop('evidence')
        # A self-consistent fingerprint must never bypass field validation.
        partial = {**b, 'research': incomplete, 'base_fingerprint': cockpit.research_fingerprint('C', 1, incomplete)}
        documents = [
            cockpit.export_research(self.db), {**self.doc, 'schema_version': True},
            {**self.doc, 'extra': 'SECRET'}, {**self.doc, 'jobs': []},
            {**self.doc, 'selection': {'mode': 'ids', 'requested_ids': ['A']}},
            {**self.doc, 'jobs': [a, a]}, {**self.doc, 'jobs': [a, partial]},
            {**self.doc, 'jobs': [a, {**b, 'personal': 'SECRET'}]},
            {**self.doc, 'jobs': [a, {**b, 'research_version': True}]},
            {**self.doc, 'jobs': [a, {**b, 'research': {**b['research'], 'title': 'changed'}}]},
            {**self.doc, 'jobs': [a, {**b, 'research': {**b['research'], 'notes': 'SECRET'}}]},
        ]
        for doc in documents:
            self.path.write_bytes(cockpit.dump(doc).encode())
            with self.assertRaises(ValueError):
                mcp.load_snapshot(self.path)
        result = subprocess.run([sys.executable, '-B', mcp.__file__, '--snapshot', self.path],
                                input=b'', capture_output=True, timeout=10)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b'')
        self.assertNotIn(str(self.path), result.stderr.decode())
        self.assertNotIn(b'SECRET', result.stderr)

    def test_bad_messages_cannot_inject_a_second_request(self):
        oversized = b' ' * (cockpit.MAX_INTAKE_BYTES + 2) + cockpit.dump(call('read_research', id='A')).encode()
        _, invalid, large, ping = self.run_stdio(HELLO, READY, b'{"a":1,"a":2}', oversized, request('ping', 2))
        for problem in invalid, large:
            self.assertEqual(problem['error']['code'], -32700)
        self.assertEqual(ping['result'], {})

    @unittest.skipUnless(os.environ.get('JOBCOCKPIT_MCP_SDK'), 'Optional local Node MCP SDK not supplied')
    def test_official_client(self):
        script = """
        const sdk = process.env.JOBCOCKPIT_MCP_SDK + '/dist/cjs/client/';
        const { Client } = require(sdk + 'index.js');
        const { StdioClientTransport } = require(sdk + 'stdio.js');
        const assert = require('node:assert/strict');
        (async () => {
          const client = new Client({name:'synthetic',version:'1'});
          const transport = new StdioClientTransport({command:process.argv[1],args:process.argv.slice(2)});
          const call = (name, args) => client.callTool({name, arguments:args});
          try {
            await client.connect(transport);
            assert.equal((await client.listTools()).tools.length,3);
            assert.equal((await call('search_research',{})).structuredContent.total,2);
            const {id,research_version,base_fingerprint} = (await call('read_research',{id:'A'})).structuredContent;
            const args = {id,base_version:research_version,base_fingerprint,research:{hours:'30'},
              source_url:'https://example.org/job',checked_at:'2025-02-10',source_note:'Example',rationale:'Test'};
            const preview=(await call('preview_update',args)).structuredContent;
            assert.equal(preview.changes.hours.incoming,'30');
            assert.equal(preview.proposal_document.schema_version,2);
            assert.equal(preview.proposal_document.proposals[0].base_fingerprint,args.base_fingerprint);
            assert.equal((await call('preview_update',{...args,base_version:2})).isError,true);
          } finally { await client.close(); }
        })().catch(error => { console.error(error); process.exitCode = 1; });
        """
        subprocess.run(['node', '-e', script, sys.executable, '-B', mcp.__file__, '--snapshot', self.path],
                       check=True, timeout=15)
