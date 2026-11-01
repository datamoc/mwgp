"""Helpers shared by the scripts that rate commands in compatibilite.sqlite.

Every rating script used to carry its own copy of `source`, `item` and `update`; they live here once. A script opens the database with
`RatingDb()` (the reference file, or the path given as the first argument, or the one in the COMPAT_DB environment variable, which lets a
script be tried on a copy), registers the files its ratings cite with `source`, and rates with `update`. A rating that does not change is
left alone; a replaced one is kept in `assessment_history` with the reason. Scripts using it are idempotent.
"""
import datetime
import hashlib
import os
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB = ROOT / 'references/compatibilite.sqlite'


class RatingDb:
    def __init__(self, path=None):
        self.path = Path(path or os.environ.get('COMPAT_DB') or DEFAULT_DB)
        self.today = datetime.date.today().isoformat()
        self.db = sqlite3.connect(self.path)
        self.db.execute('PRAGMA foreign_keys=ON')
        self.changes = 0

    def source(self, path, description):
        """Register (or refresh the hash of) a repository file a rating cites; returns its source id."""
        digest = hashlib.sha256((ROOT / path).read_bytes()).hexdigest()
        self.db.execute('INSERT INTO sources(path,sha256,description) VALUES (?,?,?) ON CONFLICT(path) DO UPDATE SET sha256=excluded.sha256',
                        (path, digest, description))
        return self.db.execute('SELECT id FROM sources WHERE path=?', (path,)).fetchone()[0]

    def item(self, engine, kind, code):
        row = self.db.execute('SELECT id FROM items WHERE engine_id=? AND kind=? AND code=?', (engine, kind, str(code))).fetchone()
        return row[0] if row else None

    def rate(self, item_id, component, status, detail, source_id, reason, only_from=None):
        """Set one rating, keeping the replaced one in the history. `status=None` keeps the current status. `only_from` restricts the change to a rating currently in those statuses.
        Returns True when the database changed."""
        old = self.db.execute('SELECT status,detail,source_id,assessed_at FROM assessments WHERE item_id=? AND component=?', (item_id, component)).fetchone()
        if status is None:   # keep the current status, change only the detail and the source
            if not old:
                raise ValueError('a rating with no status needs an existing one')
            status = old[0]
        if old and (old[0], old[1], old[2]) == (status, detail, source_id):
            return False
        if only_from is not None and (not old or old[0] not in only_from):
            return False
        if old:
            self.db.execute('INSERT INTO assessment_history(item_id,component,old_status,old_detail,old_source_id,old_assessed_at,changed_at,reason) VALUES (?,?,?,?,?,?,?,?)',
                            (item_id, component, *old, self.today, reason))
            self.db.execute('UPDATE assessments SET status=?,detail=?,source_id=?,assessed_at=? WHERE item_id=? AND component=?',
                            (status, detail, source_id, self.today, item_id, component))
        else:
            self.db.execute('INSERT INTO assessments VALUES (?,?,?,?,?,?)', (item_id, component, status, detail, source_id, self.today))
        self.changes += 1
        return True

    def update(self, engine, kind, code, component, status, detail, source_id, reason):
        """Rate the item (engine, kind, code); an item that does not exist is reported, not created."""
        item_id = self.item(engine, kind, code)
        if item_id is None:
            print('missing item:', engine, kind, code)
            return False
        return self.rate(item_id, component, status, detail, source_id, reason)
