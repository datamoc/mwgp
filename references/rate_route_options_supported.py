"""Re-rate the route-option move commands (codes 29-36 of MV, MZ, XP, VX, VX Ace) from a stale
'partial' to 'supported': the converters map each code to { routeOption: { option, value } }
(tools/convert-mv.js and tools/convert-rgss.js, the [29..36] branch), and the player stores the
option (setRouteOption) and applies every one of them — speed (playerRouteSpeed / moveInterval),
frequency (moveInterval / stopFrames), walkAnimation and stepAnimation (updateEventAnimation),
directionFix (updateRoutes and autonomous movement, src/player/player-core.js). The previous
'partial' was conservative, not a gap. History-preserving, only upgrades 'partial', idempotent.
Usage: python references/rate_route_options_supported.py [db]
"""
import datetime
import os
import sqlite3
import sys

DB = sys.argv[1] if len(sys.argv) > 1 and not sys.argv[1].startswith('-') else os.path.join(os.path.dirname(os.path.abspath(__file__)), 'compatibilite.sqlite')
TODAY = datetime.date.today().isoformat()

OPTIONS = {
    '29': ('speed', "speed -> playerRouteSpeed / moveInterval"),
    '30': ('frequency', "frequency -> moveInterval / stopFrames"),
    '31': ('walkAnimation', "walkAnimation on -> updateEventAnimation"),
    '32': ('walkAnimation', "walkAnimation off -> updateEventAnimation"),
    '33': ('stepAnimation', "stepAnimation on -> updateEventAnimation"),
    '34': ('stepAnimation', "stepAnimation off -> updateEventAnimation"),
    '35': ('directionFix', "directionFix on -> updateRoutes / autonomous movement"),
    '36': ('directionFix', "directionFix off -> updateRoutes / autonomous movement"),
}
REASON = "Route options verifiees dans le code : convertisseur et player complet (rate_route_options_supported.py)"

db = sqlite3.connect(DB)
db.execute('PRAGMA foreign_keys=ON')
src = db.execute("SELECT id FROM sources WHERE path='src/player/player-core.js'").fetchone()
assert src, 'player-core.js source row missing'
src = src[0]

promoted = 0
for engine in ('mv', 'mz', 'xp', 'vx', 'ace'):
    for code, (option, evidence) in OPTIONS.items():
        row = db.execute('''SELECT i.id, p.status, p.detail, p.assessed_at FROM items i
            JOIN assessments p ON p.item_id=i.id AND p.component='player'
            WHERE i.engine_id=? AND i.kind='move_command' AND i.code=?''', (engine, code)).fetchone()
        if not row:
            continue
        item, old_status, old_detail, old_at = row
        if old_status == 'partial':
            detail = f"Étape convertie en routeOption {{ option: '{option}' }} et appliquée par le player ({evidence}) ; les deux côtés couvrent la forme standard."
            db.execute('INSERT INTO assessment_history(item_id,component,old_status,old_detail,old_source_id,old_assessed_at,changed_at,reason) VALUES (?,?,?,?,?,?,?,?)',
                       (item, 'player', old_status, old_detail, None, old_at, TODAY, REASON))
            db.execute('UPDATE assessments SET status=?,detail=?,source_id=?,assessed_at=? WHERE item_id=? AND component=?',
                       ('supported', detail, src, TODAY, item, 'player'))
            promoted += 1
        # Pipeline follows: converter and player are both complete for this step.
        pipe = db.execute("SELECT status, detail, assessed_at FROM assessments WHERE item_id=? AND component='pipeline'", (item,)).fetchone()
        if pipe and pipe[0] == 'partial':
            db.execute('INSERT INTO assessment_history(item_id,component,old_status,old_detail,old_source_id,old_assessed_at,changed_at,reason) VALUES (?,?,?,?,?,?,?,?)',
                       (item, 'pipeline', pipe[0], pipe[1], None, pipe[2], TODAY, REASON))
            db.execute('UPDATE assessments SET status=?,detail=?,source_id=?,assessed_at=? WHERE item_id=? AND component=?',
                       ('supported', f"Étape convertie en routeOption et appliquée ({evidence}) : convertisseur et player tous deux complets.", src, TODAY, item, 'pipeline'))
            promoted += 1
        # Pipeline follows: converter and player are both complete for this step.
        pipe = db.execute("SELECT status, detail, assessed_at FROM assessments WHERE item_id=? AND component='pipeline'", (item,)).fetchone()
        if pipe and pipe[0] == 'partial':
            db.execute('INSERT INTO assessment_history(item_id,component,old_status,old_detail,old_source_id,old_assessed_at,changed_at,reason) VALUES (?,?,?,?,?,?,?,?)',
                       (item, 'pipeline', pipe[0], pipe[1], None, pipe[2], TODAY, REASON))
            db.execute('UPDATE assessments SET status=?,detail=?,source_id=?,assessed_at=? WHERE item_id=? AND component=?',
                       ('supported', f"Étape convertie en routeOption et appliquée ({evidence}) : convertisseur et player tous deux complets.", src, TODAY, item, 'pipeline'))
            promoted += 1

db.commit()
print('move_command player rows promoted to supported:', promoted)
print('integrity:', db.execute('PRAGMA integrity_check').fetchone()[0])
db.close()
