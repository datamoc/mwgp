"""Promote converter cells from 'partial' to 'supported' when real converted games prove them.

Every converted manifest carries compatibility.commands: for each event command code the game uses, how many times it
appears and whether the converter handled every used shape (supported) or left a loud marker or a fallback (partial /
unsupported). A converter cell is promoted here only when the code is used (count > 0) in at least one local game of that
engine and is 'supported' in EVERY game that uses it. Only the converter column moves: it says nothing about the player.
The old rating stays in assessment_history. Idempotent; re-run after reconverting games.
"""
import datetime, json, sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB = ROOT / 'references/compatibilite.sqlite'
ENGINES = {'rpg-maker-mv': 'mv', 'rpg-maker-mz': 'mz', 'rpg-maker-xp': 'xp', 'rpg-maker-2003': '2003', 'rpg-maker-2000': '2000'}
SOURCE = {'mv': 'tools/convert-mv.js', 'mz': 'tools/convert-mv.js', 'xp': 'tools/convert-rgss.js', '2003': 'tools/convert-lcf.mjs', '2000': 'tools/convert-lcf.mjs'}
today = datetime.date.today().isoformat()

evidence = {}   # engine -> code -> list of (game, status, count)
for manifest in sorted((ROOT / 'MWGP_versions').glob('*/mwgp.json')):
    data = json.loads(manifest.read_text(encoding='utf8'))
    engine = ENGINES.get(str((data.get('source') or {}).get('engine')))
    commands = (data.get('compatibility') or {}).get('commands') or {}
    if not engine or not commands:
        continue
    for code, info in commands.items():
        evidence.setdefault(engine, {}).setdefault(str(code), []).append((manifest.parent.name, info.get('status'), int(info.get('count') or 0)))

db = sqlite3.connect(DB)
changed = 0
for engine, codes in evidence.items():
    source = db.execute('SELECT id FROM sources WHERE path=?', (SOURCE[engine],)).fetchone()
    for code, uses in codes.items():
        used = [use for use in uses if use[2] > 0]
        if not used or any(status != 'supported' for _, status, _ in used):
            continue
        row = db.execute("""SELECT i.id, a.status, a.detail, a.source_id, a.assessed_at FROM items i JOIN assessments a ON a.item_id=i.id AND a.component='converter'
                            WHERE i.engine_id=? AND i.kind='event_command' AND i.code=? AND a.status='partial'""", (engine, code)).fetchone()
        if not row:
            continue
        item, status, detail, old_source, assessed = row
        games = '; '.join(f'{game} ({count} usage{"s" if count > 1 else ""})' for game, _, count in used)
        db.execute('INSERT INTO assessment_history(item_id,component,old_status,old_detail,old_source_id,old_assessed_at,changed_at,reason) VALUES (?,?,?,?,?,?,?,?)',
                   (item, 'converter', status, detail, old_source, assessed, today, 'Preuve sur de vrais jeux convertis : rapport compatibility.commands = supported'))
        db.execute("UPDATE assessments SET status='supported',detail=?,source_id=?,assessed_at=? WHERE item_id=? AND component='converter'",
                   (f'Converti sans marqueur ni repli dans les jeux locaux qui l’emploient, d’après leur rapport compatibility.commands (supported) : {games}. Ne couvre que les formes de paramètres réellement utilisées par ces jeux. Détail précédent : {detail}', source[0] if source else old_source, today, item))
        changed += 1
db.commit()
print('converter cells promoted:', changed)
