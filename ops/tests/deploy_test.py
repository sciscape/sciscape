#!/usr/bin/env python3
"""Deployment regression tests; all external commands are replaced by local fakes."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

OPS = Path(__file__).resolve().parents[1]

class DeploymentTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.work = Path(self.temp.name)
        self.repo = self.work / 'repo'
        self.repo.mkdir()
        shutil.copytree(OPS, self.repo / 'ops', ignore=shutil.ignore_patterns('__pycache__'))
        (self.repo / 'web').mkdir()
        (self.repo / 'web/wrangler.jsonc').write_text('{}')
        self.search_bindings = self.repo / 'web/d1/search/bindings.json'
        self.search_bindings.parent.mkdir(parents=True)
        self.search_bindings.write_text('{"test":null,"production":null}')
        self.git('init', '-q')
        self.git('config', 'user.email', 'test@example.invalid')
        self.git('config', 'user.name', 'Test')
        self.commit()
        self.bin = self.work / 'bin'
        self.bin.mkdir()
        self.env = dict(os.environ, PATH=f'{self.bin}:{os.environ["PATH"]}',
                        SCISCAPE_ENVIRONMENT='test', SUPABASE_PROJECT_REF='a' * 20,
                        CLOUDFLARE_ACCOUNT_ID='account', CLOUDFLARE_API_TOKEN='token',
                        SCISCAPE_GATEWAY_SECRET='gateway-test-secret', SUPABASE_ANON_KEY='anon-test-key',
                        TEST_LOG=str(self.work / 'call.json'))
        self.fake('npx', '''import json, os, pathlib, stat, sys
args = sys.argv[1:]
p = pathlib.Path(args[args.index('--secrets-file') + 1])
assert stat.S_IMODE(p.stat().st_mode) == 0o600
assert stat.S_IMODE(p.parent.stat().st_mode) == 0o700
assert json.loads(p.read_text()) == {'SCISCAPE_GATEWAY_SECRET': 'gateway-test-secret', 'SUPABASE_ANON_KEY': 'anon-test-key'}
pathlib.Path(os.environ['TEST_LOG']).write_text(json.dumps({'args': args, 'secret_path': str(p)}))
sys.exit(int(os.environ.get('TEST_EXIT', '0')))
''')

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.repo, text=True).strip()

    def commit(self):
        self.git('add', '-A')
        self.git('commit', '-qm', 'test', '--allow-empty')
        return self.git('rev-parse', 'HEAD')

    def fake(self, name, body):
        file = self.bin / name
        file.write_text('#!/usr/bin/env python3\n' + body)
        file.chmod(0o755)

    def deploy(self, *args):
        return subprocess.run(['bash', 'ops/deploy/deploy.sh', 'test', *args, '--from-env'],
                              cwd=self.repo, env=self.env, text=True, capture_output=True)

    def test_atomic_worker_secrets_and_cleanup_on_success_and_failure(self):
        for code in (0, 1):
            self.env['TEST_EXIT'] = str(code)
            result = self.deploy('worker')
            self.assertEqual(result.returncode, code, result.stderr)
            call = json.loads((self.work / 'call.json').read_text())
            self.assertIn('SUPABASE_URL:https://' + 'a' * 20 + '.supabase.co', call['args'])
            self.assertIn('SCISCAPE_COMMIT:' + self.git('rev-parse', 'HEAD'), call['args'])
            self.assertFalse(Path(call['secret_path']).parent.exists())
            self.assertNotIn('gateway-test-secret', result.stdout + result.stderr)
            self.assertNotIn('anon-test-key', result.stdout + result.stderr)

    def test_d1_migrations_run_before_the_worker_with_the_pinned_database(self):
        self.search_bindings.write_text('{"test":"9cb9ae0b-197a-496b-88e7-117150c2da71"}')
        self.commit()
        self.fake('node', """import os, pathlib, sys
_, source, target, environment, database = sys.argv[1:]
assert source == 'wrangler.jsonc' and environment == 'test'
assert database == '9cb9ae0b-197a-496b-88e7-117150c2da71'
pathlib.Path(target).write_text('generated')
pathlib.Path(os.environ['TEST_LOG']).write_text(target)
""")
        self.fake('npx', r"""import json, os, pathlib, sys
args = sys.argv[1:]
log = pathlib.Path(os.environ['TEST_LOG'])
cfg = pathlib.Path(log.read_text().splitlines()[0])
assert args[args.index('--config') + 1] == str(cfg) and cfg.read_text() == 'generated'
if args[2:5] == ['d1', 'migrations', 'apply']:
    assert 'SEARCH_INDEX' in args and '--remote' in args
    if os.environ.get('D1_FAILURE'):
        sys.exit(3)
    with log.open('a') as out: out.write('\nD1 migrated')
else:
    assert args[2] == 'deploy' and log.read_text().endswith('D1 migrated')
""")
        result = self.deploy('worker')
        self.assertEqual(result.returncode, 0, result.stderr)
        config_file = (self.work / 'call.json').read_text().splitlines()[0]
        self.assertFalse(Path(config_file).exists())
        self.env['D1_FAILURE'] = '1'
        self.assertEqual(self.deploy('worker').returncode, 3)
        self.assertFalse(Path((self.work / 'call.json').read_text()).exists())

    def test_worker_only_does_not_require_database_credentials(self):
        self.env['SUPABASE_DB_HOST'] = 'aws-0-us-east-1.pooler.supabase.com'
        self.env.pop('SUPABASE_DB_PASSWORD', None)
        self.assertEqual(self.deploy('worker').returncode, 0)

    def test_all_targets_validated_before_worker_mutation(self):
        self.env.pop('DATABASE_URL', None)
        result = self.deploy('worker', 'cron')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('DATABASE_URL is not set', result.stderr)
        self.assertFalse((self.work / 'call.json').exists())

    def test_pinned_cli_uses_explicit_remote_targets(self):
        self.env.update(SUPABASE_ACCESS_TOKEN='test-token', SUPABASE_DB_PASSWORD='test-password',
                        SUPABASE_DB_HOST='aws-0-us-east-1.pooler.supabase.com')
        (self.repo / 'supabase/functions/example').mkdir(parents=True)
        (self.repo / 'supabase/functions/example/index.ts').write_text('export {};')
        self.commit()
        result = self.deploy('migrations', 'functions', '--dry-run')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('db push --remote=*** --yes', result.stdout)
        self.assertIn('functions deploy example --remote=' + 'a' * 20 + ' --use-api --yes', result.stdout)
        self.assertNotIn('--linked', result.stdout)
        self.assertNotIn('test-password', result.stdout)

    def test_pooler_url_is_encoded_and_missing_connection_fails_before_mutation(self):
        self.fake('supabase', """import json, os, pathlib, sys
pathlib.Path(os.environ['TEST_LOG']).write_text(json.dumps(sys.argv[1:]))
""")
        self.env.pop('DATABASE_URL', None)
        self.env.pop('SUPABASE_DB_HOST', None)
        self.assertNotEqual(self.deploy('worker', 'migrations').returncode, 0)
        self.assertFalse((self.work / 'call.json').exists())
        self.env.update(SUPABASE_DB_PASSWORD='a@b/c:#', SUPABASE_DB_HOST='aws-0-us-east-1.pooler.supabase.com')
        result = self.deploy('migrations')
        self.assertEqual(result.returncode, 0, result.stderr)
        args = json.loads((self.work / 'call.json').read_text())
        url = next(arg.split('=', 1)[1] for arg in args if arg.startswith('--remote='))
        self.assertEqual(url, 'postgresql://postgres.' + 'a' * 20 + ':a%40b%2Fc%3A%23@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=require')
        self.assertNotIn('a%40b', result.stdout + result.stderr)

    def test_environment_inputs_and_project_ref_guarded(self):
        self.assertNotEqual(self.deploy('worker', '--env-file', '/tmp/unused').returncode, 0)
        self.env['SCISCAPE_ENVIRONMENT'] = 'production'
        self.assertNotEqual(self.deploy('worker').returncode, 0)
        self.env['SCISCAPE_ENVIRONMENT'] = 'test'
        self.env['SUPABASE_PROJECT_REF'] = 'https://wrong-project'
        self.assertNotEqual(self.deploy('worker').returncode, 0)
        self.assertFalse((self.work / 'call.json').exists())

    def test_production_migrations_require_the_backup_of_the_same_database(self):
        self.fake('supabase', '''
import os, pathlib, sys
assert pathlib.Path(os.environ['TEST_LOG']).read_text() == 'backup completed'
assert '--remote=' + os.environ['DATABASE_URL'] in sys.argv
''')
        (self.repo / 'ops/backup/publish.py').write_text('''
import os, pathlib, sys
assert sys.argv[1:] == ['pre-migration']
assert os.environ['SCISCAPE_BACKUP_DATABASE_URL'] == os.environ['DATABASE_URL']
pathlib.Path(os.environ['TEST_LOG']).write_text('backup completed' if os.environ['TEST_EXIT'] == '0' else 'backup failed')
sys.exit(int(os.environ['TEST_EXIT']))
''')
        self.commit()
        self.env.update(SCISCAPE_ENVIRONMENT='production', SCISCAPE_BACKUPS_ENABLED='true',
                        DATABASE_URL='postgresql://postgres@backup.example.invalid/postgres')
        for code in (8, 0):
            self.env['TEST_EXIT'] = str(code)
            result = subprocess.run(
                ['bash', 'ops/deploy/deploy.sh', 'production', 'migrations', '--from-env', '--yes'],
                cwd=self.repo, env=self.env, text=True, capture_output=True,
            )
            self.assertEqual(result.returncode, code, result.stderr + result.stdout)

    def target(self, previous):
        return subprocess.check_output(['bash', 'ops/deploy/select-target.sh', previous],
                                       cwd=self.repo, text=True).strip()

    def test_selection_includes_backend_changes_since_last_success(self):
        base = self.git('rev-parse', 'HEAD')
        self.assertEqual(self.target(''), 'all')
        self.assertEqual(self.target('f' * 40), 'all')
        self.assertEqual(self.target(base), 'none')
        (self.repo / 'README.md').write_text('Docs')
        self.commit()
        self.assertEqual(self.target(base), 'none')
        (self.repo / 'web/app.ts').write_text('UI')
        ui = self.commit()
        self.assertEqual(self.target(base), 'worker')
        (self.repo / 'supabase').mkdir()
        (self.repo / 'supabase/migration.sql').write_text('SQL')
        self.commit()
        (self.repo / 'web/app.ts').write_text('Later UI')
        self.commit()
        self.assertEqual(self.target(ui), 'all')

    def plugin_paths(self, previous):
        return subprocess.check_output(['bash', 'ops/deploy/plugin-paths.sh', previous],
                                       cwd=self.repo, text=True).split()

    def test_plugin_paths_are_the_pages_the_sci_plugin_reads(self):
        for path in ('web/content/AGENTS.md', 'web/content/REVIEW.md', 'web/src/routes/agents.ts',
                     'web/src/routes/publication.ts', 'web/src/html/contribution.ts',
                     'web/src/html/layout.ts'):
            (self.repo / path).parent.mkdir(parents=True, exist_ok=True)
            (self.repo / path).write_text('v1')
        base = self.commit()
        self.assertEqual(self.plugin_paths(base), [])
        self.assertEqual(self.plugin_paths(''), ['web/content/AGENTS.md', 'web/content/REVIEW.md',
                                                 'web/src/html/contribution.ts', 'web/src/routes/agents.ts',
                                                 'web/src/routes/publication.ts'])
        self.assertEqual(self.plugin_paths('f' * 40), self.plugin_paths(''))
        (self.repo / 'web/src/html/layout.ts').write_text('v2')
        (self.repo / 'README.md').write_text('Docs')
        self.commit()
        self.assertEqual(self.plugin_paths(base), [])
        (self.repo / 'web/content/REVIEW.md').write_text('v2')
        (self.repo / 'web/src/html/contribution.ts').write_text('v2')
        (self.repo / 'web/src/routes/publication.ts').write_text('v2')
        self.commit()
        self.assertEqual(self.plugin_paths(base), ['web/content/REVIEW.md', 'web/src/html/contribution.ts',
                                                   'web/src/routes/publication.ts'])

    def release_check(self, event, *, current_sha='a' * 40, pages=None):
        self.env.update(GITHUB_REPOSITORY='test/repo', GITHUB_EVENT_NAME=event,
                        RELEASE_SHA='a' * 40, TEST_MAIN_SHA=current_sha,
                        TEST_CHECKS=json.dumps(pages))
        self.fake('gh', '''import json, os, sys
args = sys.argv[1:]
if args == ['api', 'repos/test/repo/commits/main', '--jq', '.sha']:
    print(os.environ['TEST_MAIN_SHA'])
else:
    assert args == ['api', '--paginate', 'repos/test/repo/actions/workflows/checks.yml/runs'
                    '?head_sha=' + os.environ['RELEASE_SHA'] + '&per_page=100'], args
    for page in json.loads(os.environ['TEST_CHECKS']):
        print(json.dumps({'workflow_runs': page}))
''')
        return subprocess.run(['bash', 'ops/deploy/check-release.sh'], cwd=self.repo,
                              env=self.env, text=True, capture_output=True)

    def test_automatic_release_uses_trigger_and_still_requires_tip_of_main(self):
        passed = self.release_check('workflow_run')
        self.assertEqual(passed.returncode, 0, passed.stderr + passed.stdout)
        stale = self.release_check('workflow_run', current_sha='b' * 40)
        self.assertNotEqual(stale.returncode, 0)
        self.assertIn('superseded', stale.stdout)

    def test_manual_release_requires_successful_checks_from_main_and_exact_sha(self):
        valid = {'head_sha': 'a' * 40, 'head_branch': 'main',
                 'head_repository': {'full_name': 'test/repo'}, 'event': 'push',
                 'status': 'completed', 'conclusion': 'success'}
        rejected = [dict(valid, **overrides) for overrides in (
            {'head_sha': 'b' * 40},
            {'head_branch': 'feature'},
            {'head_repository': {'full_name': 'fork/repo'}},
            {'event': 'pull_request'},
            {'status': 'in_progress'},
            {'conclusion': 'failure'},
        )]
        failure = self.release_check('workflow_dispatch', pages=[rejected])
        self.assertNotEqual(failure.returncode, 0)
        self.assertIn('No completed, successful Checks run', failure.stdout)
        for event in ('push', 'workflow_dispatch'):
            with self.subTest(event=event):
                passed = self.release_check('workflow_dispatch', pages=[rejected, [dict(valid, event=event)]])
                self.assertEqual(passed.returncode, 0, passed.stderr + passed.stdout)

    def test_release_baseline_requires_an_executed_successful_smoke_step(self):
        self.env['GITHUB_REPOSITORY'] = 'test/repo'
        self.fake('gh', '''import json, sys
path = sys.argv[-1]
if 'workflows/deploy.yml' in path:
    value = {'workflow_runs': [
      {'id': 2, 'event': 'workflow_run', 'display_title': 'Release ' + 'b' * 40},
      {'id': 1, 'event': 'workflow_run', 'display_title': 'Release ' + 'a' * 40}]}
else:
    value = {'jobs': [{'steps': [{'name': 'Check the deployed release',
                                'conclusion': 'skipped' if '/2/' in path else 'success'}]}]}
print(json.dumps(value))
''')
        result = subprocess.check_output(['python3', 'ops/deploy/previous-release.py'],
                                         cwd=self.repo, env=self.env, text=True)
        self.assertEqual(result.strip(), 'a' * 40)

if __name__ == '__main__':
    unittest.main()
