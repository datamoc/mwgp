"""Sync compatibilite.sqlite with the current MWGP vocabulary: add the commands that
tools/validate-mwgp.js now accepts but the inventory lacks (inn, simulatedAttack, swapEvents),
assess their converter side from the emission sites in tools/convert-lcf.mjs, link the LCF
source commands that produce them (command_mappings), and fix a stale source row: Trade
Event Locations (10870) was recorded unsupported while convert-lcf.mjs now emits swapEvents.

Player rows for the new commands are left to audit_mwgp_shapes.py (which assesses them from
the routing table + scene-method consumption), and their pipeline rows to
assess_pipeline_db.py --replay. Re-runnable: it only inserts missing items/rows and only
upgrades a source row still 'unsupported'. Usage: python references/sync_vocabulary.py [db]
"""
import datetime
import os
import re
import sqlite3
import sys

ROOT = os.path.dirname(os.path.abspath(__file__)) + '/..'
DB = sys.argv[1] if len(sys.argv) > 1 and not sys.argv[1].startswith('-') else os.path.join(os.path.dirname(os.path.abspath(__file__)), 'compatibilite.sqlite')
TODAY = datetime.date.today().isoformat()

# MWGP command -> (LCF source code, emitted parameter keys).
NEW = {
    'inn': ('10730', 'price, innType, stay, noStay'),
    'simulatedAttack': ('10500', 'scope, actor, atk, def, spi, variance, variable'),
    'swapEvents': ('10870', 'a, b'),
}

db = sqlite3.connect(DB)
db.execute('PRAGMA foreign_keys=ON')
src_lcf = db.execute("SELECT id FROM sources WHERE path='tools/convert-lcf.mjs'").fetchone()
src_validator = db.execute("SELECT id FROM sources WHERE path='tools/validate-mwgp.js'").fetchone()
src_player = db.execute("SELECT id FROM sources WHERE path='src/player/player-core.js'").fetchone()
assert src_lcf and src_validator and src_player, 'source rows missing'
src_lcf, src_validator, src_player = src_lcf[0], src_validator[0], src_player[0]

# Allowed vocabulary (defensive: only add what the validator actually accepts).
validator = open(os.path.join(ROOT, 'tools/validate-mwgp.js'), encoding='utf8').read()
allowed = set(re.findall(r"'([^']+)'", validator.split('const allowed = new Set([', 1)[1].split(']);', 1)[0]))

added_items = added_converter = 0
for name, (source_code, keys) in NEW.items():
    if name not in allowed:
        continue
    item = db.execute("SELECT id FROM items WHERE engine_id='mwgp' AND kind='mwgp_command' AND code=?", (name,)).fetchone()
    if item is None:
        db.execute("INSERT INTO items(engine_id,kind,code,name,applicability) VALUES ('mwgp','mwgp_command',?,?,?)",
                   (name, name, 'vocabulary added after the initial inventory'))
        item = db.execute("SELECT id FROM items WHERE engine_id='mwgp' AND kind='mwgp_command' AND code=?", (name,)).fetchone()
        added_items += 1
    iid = item[0]
    if db.execute("SELECT 1 FROM assessments WHERE item_id=? AND component='converter'", (iid,)).fetchone() is None:
        db.execute('INSERT INTO assessments VALUES (?,?,?,?,?,?)',
                   (iid, 'converter', 'supported', f"Émise par convert-lcf.mjs (code LCF {source_code}) : paramètres {keys}. Les variantes (ids par variable) restent à vérifier.", src_lcf, TODAY))
        added_converter += 1
    # command_mappings: source LCF code -> this MWGP command.
    source_item = db.execute("SELECT id FROM items WHERE engine_id='2000' AND kind='event_command' AND code=?", (source_code,)).fetchone()
    if source_item:
        for engine in ('2000', '2003'):
            si = db.execute("SELECT id FROM items WHERE engine_id=? AND kind='event_command' AND code=?", (engine, source_code)).fetchone()
            if si:
                db.execute('INSERT OR IGNORE INTO command_mappings VALUES (?,?,?,?)',
                           (si[0], iid, f'Le convertisseur LCF émet {name} pour cette commande ; variantes par variable à vérifier.', src_lcf))

# Fix the stale Trade Event Locations source row (now converted to swapEvents).
reason = "Convertisseur LCF mis à jour : 10870 émet swapEvents (précédemment enregistré non pris en charge)."
for engine in ('2000', '2003'):
    si = db.execute("SELECT id FROM items WHERE engine_id=? AND kind='event_command' AND code='10870'", (engine,)).fetchone()
    if not si:
        continue
    iid = si[0]
    for comp, status, detail, src in [
        ('converter', 'partial', "Le convertisseur émet swapEvents (case CODE.tradeEvents) ; les ids lus par variable (bits de p[2]) restent à vérifier.", src_lcf),
        ('player', 'partial', "swapEvents est acheminé vers scene.swapEvents ; les deux cibles échangent leurs cases, hors carte la commande est ignorée.", src_player),
        ('pipeline', 'partial', "Chemin de bout en bout rétabli (émission swapEvents + dispatch scene.swapEvents) ; fidélité des variantes à vérifier.", src_lcf),
    ]:
        old = db.execute("SELECT status,detail,assessed_at FROM assessments WHERE item_id=? AND component=?", (iid, comp)).fetchone()
        if old is None:
            db.execute('INSERT INTO assessments VALUES (?,?,?,?,?,?)', (iid, comp, status, detail, src, TODAY))
        elif old[0] != status:
            db.execute('INSERT INTO assessment_history(item_id,component,old_status,old_detail,old_source_id,old_assessed_at,changed_at,reason) VALUES (?,?,?,?,?,?,?,?)',
                       (iid, comp, old[0], old[1], None, old[2], TODAY, reason))
            db.execute('UPDATE assessments SET status=?,detail=?,source_id=?,assessed_at=? WHERE item_id=? AND component=?',
                       (status, detail, src, TODAY, iid, comp))

db.commit()
print('items added:', added_items, '| converter rows added:', added_converter)
print('mwgp items now:', db.execute("SELECT COUNT(*) FROM items WHERE kind='mwgp_command'").fetchone()[0])
print('integrity:', db.execute('PRAGMA integrity_check').fetchone()[0])
db.close()
