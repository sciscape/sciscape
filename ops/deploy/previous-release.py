#!/usr/bin/env python3
"""Find a release that actually passed smoke checks (not a skipped workflow)."""
import json
import os
import re
import subprocess

repository = os.environ['GITHUB_REPOSITORY']

def api(path):
    return json.loads(subprocess.check_output(['gh', 'api', f'repos/{repository}/{path}']))

runs = api('actions/workflows/deploy.yml/runs?branch=main&status=success&per_page=100')
for run in runs['workflow_runs']:
    match = re.fullmatch(r'Release ([0-9a-f]{40})', run['display_title'])
    if not match or run['event'] not in ('workflow_run', 'workflow_dispatch'):
        continue
    jobs = api(f"actions/runs/{run['id']}/jobs?per_page=100")
    if any(step['name'] == 'Check the deployed release' and step['conclusion'] == 'success'
           for job in jobs['jobs'] for step in job.get('steps', [])):
        print(match[1])
        break
# No proven baseline among the last 100 successful runs means a full release.
