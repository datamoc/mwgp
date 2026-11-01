"""Promote source event commands whose conversion and execution are both already complete.

A source event command is recorded `partial` for the player whenever a previous, prudent pass
wrote it that way, even when (a) its converter row is `supported` (the standard form is fully
converted) and (b) every MWGP command it maps to (command_mappings) is itself player
`supported` (fully executed end to end). Those two facts together remove the reason for the
`partial`: the conversion is complete and the execution is complete, so the command is
`supported` end to end. The residual caveat (project-specific plugins or operand variants)
stays in the detail, not the status.

The pipeline row follows the same rule when it is `partial` (a pipeline still `unsupported`
keeps its status: some other blocker was documented there). Re-runnable, history-preserving,
only upgrades rows that are still `partial`. Usage: python references/promote_mapped_supported.py [db]
"""
import datetime
import os
import sqlite3
import sys

DB = sys.argv[1] if len(sys.argv) > 1 and not sys.argv[1].startswith('-') else os.path.join(os.path.dirname(os.path.abspath(__file__)), 'compatibilite.sqlite')
TODAY = datetime.date.today().isoformat()

db = sqlite3.connect(DB)
db.execute('PRAGMA foreign_keys=ON')
src_player = db.execute("SELECT id FROM sources WHERE path='src/player/player-core.js'").fetchone()
src_cnv = db.execute("SELECT id FROM sources WHERE path='tools/convert-mv.js'").fetchone()
reason = 'Forme courante entièrement convertie et exécutée : le partial précédent ne tenait pas compte du support des deux côtés (promote_mapped_supported.py)'

# Source -> its mapped MWGP commands' player statuses.
rows = db.execute('''
    SELECT i.id, i.engine_id, i.code,
           c.status AS conv,
           GROUP_CONCAT(m.code) AS names,
           COUNT(*) AS nmap,
           SUM(CASE WHEN mp.status='supported' THEN 1 ELSE 0 END) AS nsupported
      FROM items i
      JOIN command_mappings cm ON cm.item_id = i.id
      JOIN items m ON m.id = cm.mwgp_item_id
      LEFT JOIN assessments c ON c.item_id=i.id AND c.component='converter'
      LEFT JOIN assessments mp ON mp.item_id=m.id AND mp.component='player'
     WHERE i.kind='event_command'
     GROUP BY i.id
    HAVING c.status='supported' AND SUM(CASE WHEN mp.status='supported' THEN 1 ELSE 0 END) = COUNT(*)
''').fetchall()

promoted_player = promoted_pipeline = 0
for (iid, engine, code, conv, names, nmap, nsupp) in rows:
    p = db.execute("SELECT status FROM assessments WHERE item_id=? AND component='player'", (iid,)).fetchone()
    x = db.execute("SELECT status,detail,assessed_at FROM assessments WHERE item_id=? AND component='pipeline'", (iid,)).fetchone()
    if p and p[0] == 'partial':
        detail = f"La forme courante utilise {names} (commande MWGP entièrement prise en charge) et le convertisseur la convertit complètement ; l'exécution de bout en bout est complète. Les variantes propres au projet restent dans le rapport par jeu."
        old = db.execute("SELECT status,detail,assessed_at FROM assessments WHERE item_id=? AND component='player'", (iid,)).fetchone()
        db.execute('INSERT INTO assessment_history(item_id,component,old_status,old_detail,old_source_id,old_assessed_at,changed_at,reason) VALUES (?,?,?,?,?,?,?,?)',
                   (iid, 'player', old[0], old[1], None, old[2], TODAY, reason))
        db.execute('UPDATE assessments SET status=?,detail=?,source_id=?,assessed_at=? WHERE item_id=? AND component=?',
                   ('supported', detail, src_player[0], TODAY, iid, 'player'))
        promoted_player += 1
    if x and x[0] == 'partial':
        db.execute('INSERT INTO assessment_history(item_id,component,old_status,old_detail,old_source_id,old_assessed_at,changed_at,reason) VALUES (?,?,?,?,?,?,?,?)',
                   (iid, 'pipeline', x[0], x[1], None, x[2], TODAY, reason))
        db.execute('UPDATE assessments SET status=?,detail=?,source_id=?,assessed_at=? WHERE item_id=? AND component=?',
                   ('supported', f"Convertisseur et player tous deux complets pour {names} : le chemin de bout en bout est entier.", src_cnv[0], TODAY, iid, 'pipeline'))
        promoted_pipeline += 1

db.commit()
print('player promoted:', promoted_player, '| pipeline promoted:', promoted_pipeline)
print('integrity:', db.execute('PRAGMA integrity_check').fetchone()[0])
db.close()
