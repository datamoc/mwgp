"""Assign a source to assessments that were recorded without one, using the evidence the
inventory itself follows: converter facts cite the engine's converter file, player facts cite
src/player/player-core.js, and functional-area (feature) facts cite AGENTS.md (the architecture
note they were written from). MWGP vocabulary facts cite tools/validate-mwgp.js. The rule is
by (kind, engine, component), matching how the existing rows already cite their sources, so a
NULL left by an ad-hoc script gets the same provenance a fresh pass would give it.

Dry run by default: it prints the planned assignments and touches nothing. Pass --apply to
write them (history-preserving, only source_id changes). Re-runnable: only NULL source_id cells
are considered. Usage: python references/assign_missing_sources.py [db] [--apply]
"""
import datetime
import os
import sys

ARGS = [a for a in sys.argv[1:] if not a.startswith('-')]
DB = ARGS[0] if ARGS else os.path.join(os.path.dirname(os.path.abspath(__file__)), 'compatibilite.sqlite')
APPLY = '--apply' in sys.argv
TODAY = datetime.date.today().isoformat()

# engine -> converter source (as the DB's existing converter rows cite it).
CONVERTER = {
    'mv': 'tools/convert-mv.js', 'mz': 'tools/convert-mv.js',
    'xp': 'tools/convert-rgss.js', 'vx': 'tools/rgss-vx.mjs', 'ace': 'tools/rgss-ace.mjs',
    '2000': 'tools/convert-lcf.mjs', '2003': 'tools/convert-lcf.mjs',
    'mwgp': 'tools/validate-mwgp.js',
}
PLAYER = 'src/player/player-core.js'
ARCHITECTURE = 'AGENTS.md'


def source_path(kind, engine, component):
    """The evidence file backing an assessment of this row, or None when no rule applies."""
    if kind == 'feature':
        return ARCHITECTURE
    if component == 'player':
        return PLAYER
    if component == 'converter':
        return CONVERTER.get(engine)
    if component == 'pipeline':
        return CONVERTER.get(engine) or ARCHITECTURE
    return None


import sqlite3
db = sqlite3.connect(DB)
db.execute('PRAGMA foreign_keys=ON')
ids = {row[1]: row[0] for row in db.execute('SELECT id, path FROM sources')}  # path -> id

rows = db.execute('''
    SELECT a.item_id, i.engine_id, i.kind, i.code, a.component
      FROM assessments a JOIN items i ON i.id = a.item_id
     WHERE a.source_id IS NULL''').fetchall()

planned = {}
for (item, engine, kind, code, comp) in rows:
    path = source_path(kind, engine, comp)
    if path and path in ids:
        planned.setdefault(path, []).append((item, comp))

print('assessments without a source:', len(rows), '| plan gives a source to:',
      sum(len(v) for v in planned.values()), '| left as is:',
      len(rows) - sum(len(v) for v in planned.values()))
for path, cells in sorted(planned.items(), key=lambda kv: -len(kv[1])):
    print(f'  {path}: {len(cells)} cells')

if APPLY:
    changed = 0
    for path, cells in planned.items():
        sid = ids[path]
        for (item, comp) in cells:
            old = db.execute('SELECT status, detail, assessed_at FROM assessments WHERE item_id=? AND component=?', (item, comp)).fetchone()
            db.execute('INSERT INTO assessment_history(item_id,component,old_status,old_detail,old_source_id,old_assessed_at,changed_at,reason) VALUES (?,?,?,?,?,?,?,?)',
                       (item, comp, old[0], old[1], None, old[2], TODAY, 'Source manquante attribuée par la règle (kind, moteur, composant) de assign_missing_sources.py'))
            db.execute('UPDATE assessments SET source_id=? WHERE item_id=? AND component=?', (sid, item, comp))
            changed += 1
    db.commit()
    print('sources assigned:', changed)
    print('integrity:', db.execute('PRAGMA integrity_check').fetchone()[0])
else:
    print('dry run: pass --apply to write')
db.close()
