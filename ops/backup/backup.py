#!/usr/bin/env python3
"""Write a private PostgreSQL archive without putting credentials in argv or logs."""
import hashlib
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path


def main():
    if len(sys.argv)!=2 or not os.environ.get('PGSERVICE'):
        raise SystemExit('Usage: PGSERVICE=sciscape-backup python ops/backup/backup.py OUTPUT_DIR')
    root=Path(sys.argv[1]);root.mkdir(mode=0o700,parents=True,exist_ok=True)
    name=datetime.now(timezone.utc).strftime('sciscape-%Y%m%dT%H%M%SZ.dump')
    output=root/name;partial=root/(name+'.partial')
    fd=os.open(partial,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
    try:
        with os.fdopen(fd,'wb') as f:
            subprocess.run(['pg_dump','--format=custom','--schema=sciscape_private','--schema=sciscape_catalog_v1',
                '--exclude-table-data=sciscape_private.verification_locks','--exclude-table-data=sciscape_private.rate_limits'],stdout=f,check=True)
        digest=hashlib.sha256(partial.read_bytes()).hexdigest();partial.rename(output)
        manifest={'format':'sciscape-pg-backup/1','file':name,'sha256':digest,'bytes':output.stat().st_size,'created_at':datetime.now(timezone.utc).isoformat()}
        manifest_path=root/(name+'.json');manifest_path.write_text(json.dumps(manifest,indent=2)+'\n');manifest_path.chmod(0o600)
        print(output)
    except Exception:
        partial.unlink(missing_ok=True);raise

if __name__=='__main__':main()
