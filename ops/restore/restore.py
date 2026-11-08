#!/usr/bin/env python3
"""Restore only into an explicitly selected empty test database."""
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path


def main():
    if len(sys.argv)!=2 or not os.environ.get('PGSERVICE') or os.environ.get('SCISCAPE_RESTORE_TARGET')!='empty-test-database':
        raise SystemExit('Set PGSERVICE and SCISCAPE_RESTORE_TARGET=empty-test-database; pass a backup manifest')
    path=Path(sys.argv[1]);m=json.loads(path.read_text());archive=path.parent/m['file']
    if archive.parent.resolve()!=path.parent.resolve() or m.get('format')!='sciscape-pg-backup/1':raise SystemExit('Invalid manifest')
    if archive.stat().st_size!=m['bytes'] or hashlib.sha256(archive.read_bytes()).hexdigest()!=m['sha256']:raise SystemExit('Backup hash mismatch')
    count=subprocess.check_output(['psql','-AtX','-v','ON_ERROR_STOP=1','-c',"select count(*) from pg_namespace where nspname in ('sciscape_private','sciscape_catalog_v1')"],text=True).strip()
    if count!='0':raise SystemExit('Refusing to restore over existing Sciscape schemas')
    subprocess.run(['pg_restore','--exit-on-error','--single-transaction','--no-owner','--dbname',f"service={os.environ['PGSERVICE']}",str(archive)],check=True)
    print('Restored. Verify moderation, revocation, catalog counts and evidence hashes before enabling traffic.')

if __name__=='__main__':main()
