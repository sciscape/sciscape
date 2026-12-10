import subprocess
import unittest
import urllib.error
from unittest.mock import Mock, patch

import check


class Safeguards(unittest.TestCase):
    def setUp(self):
        self.env = {'SUPABASE_PROJECT_REF': 'a' * 20,
                    'SUPABASE_DB_HOST': 'aws-0-us-east-1.pooler.supabase.com',
                    'SUPABASE_DB_PASSWORD': 'private-test-value',
                    'UNRELATED_SECRET': 'must-not-inherit'}

    @patch('check.subprocess.run')
    def test_read_only_bounded_client_and_no_secret_in_argv(self, run):
        run.return_value = subprocess.CompletedProcess([], 0, '{"database_connected": true}\0{"activity": [\n]}\0', '')
        result = check.database_sample(self.env)
        args, kwargs = run.call_args
        self.assertNotIn('private-test-value', repr(args))
        self.assertNotIn('UNRELATED_SECRET', kwargs['env'])
        self.assertIn('default_transaction_read_only=on', kwargs['env']['PGOPTIONS'])
        self.assertIn('statement_timeout=5000', kwargs['env']['PGOPTIONS'])
        self.assertTrue(kwargs['input'].lstrip().startswith('BEGIN READ ONLY;'))
        self.assertIn('ROLLBACK;', kwargs['input'])
        self.assertLessEqual(kwargs['timeout'], 20)
        self.assertTrue(result['records'][0]['database_connected'])
        self.assertEqual(result['records'][1], {'activity': []})

    @patch('check.subprocess.run')
    def test_failure_does_not_print_driver_details(self, run):
        run.return_value = subprocess.CompletedProcess([], 1, '', 'private-test-value too many clients')
        result = check.database_sample(self.env)
        self.assertEqual(result['error'], 'too_many_connections')
        self.assertNotIn('private-test-value', repr(result))

    @patch('check.subprocess.run', side_effect=subprocess.TimeoutExpired('psql', 18))
    def test_database_timeout(self, run):
        self.assertEqual(check.database_sample(self.env)['error'], 'connection_or_query_timed_out')

    @patch('check.urllib.request.build_opener')
    def test_http_error_only_reports_status(self, opener):
        body = Mock()
        opener.return_value.open.side_effect = urllib.error.HTTPError(
            'https://example.org', 503, 'private-test-value', {}, body)
        result = check.probe('test', 'https://example.org', {'apikey': 'private-test-value'})
        self.assertEqual(result['http_status'], 503)
        self.assertNotIn('private-test-value', repr(result))
        body.read.assert_not_called()
        body.close.assert_called_once()

    def test_redirects_are_not_followed(self):
        self.assertIsNone(check.NoRedirect().redirect_request(None, None, 302, '', {}, 'https://other.example'))


if __name__ == '__main__':
    unittest.main()
