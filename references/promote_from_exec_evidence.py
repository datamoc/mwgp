"""Promote MWGP-command player (and pipeline) cells from 'partial' to 'supported' on execution evidence.

references/exec-evidence.json (tools/exec-evidence.mjs) records how many times each MWGP command ran in the player while a bot played
each local converted game, and the uncaught page errors of that run. A command's player cell moves from 'partial' to 'supported' when it
ran at least MIN_RUNS times in total and no game that ran it reported a page error. The commands come from real converted manifests, so the
whole path (source data, converter, manifest, player) was exercised: its pipeline cell follows when the converter cell is also 'supported'.
Running without an error is weaker than checking the result against RPG Maker, and the detail says so. Idempotent; the old rating stays
in assessment_history.
"""
import datetime, json, sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MIN_RUNS = 3
today = datetime.date.today().isoformat()
evidence = json.loads((ROOT / 'references/exec-evidence.json').read_text(encoding='utf8'))
runs = {}   # command -> [(game, count, pageErrors)]
for game, data in evidence['games'].items():
    for command, count in data['commands'].items():
        runs.setdefault(command, []).append((game, int(count), len(data['pageErrors'])))

db = sqlite3.connect(ROOT / 'references/compatibilite.sqlite')
player_source = db.execute("SELECT id FROM sources WHERE path='src/player/player-core.js'").fetchone()[0]
seconds = evidence['secondsPerGame']
moved = 0


def promote(item, component, detail, source_id, reason):
    global moved
    old = db.execute('SELECT status,detail,source_id,assessed_at FROM assessments WHERE item_id=? AND component=?', (item, component)).fetchone()
    if not old or old[0] != 'partial':
        return
    db.execute('INSERT INTO assessment_history(item_id,component,old_status,old_detail,old_source_id,old_assessed_at,changed_at,reason) VALUES (?,?,?,?,?,?,?,?)',
               (item, component, *old, today, reason))
    db.execute("UPDATE assessments SET status='supported',detail=?,source_id=?,assessed_at=? WHERE item_id=? AND component=?",
               (f'{detail} Détail précédent : {old[1]}', source_id, today, item, component))
    moved += 1


for command, uses in runs.items():
    total = sum(count for _, count, _ in uses)
    if total < MIN_RUNS or any(errors for _, _, errors in uses):
        continue
    row = db.execute("SELECT id FROM items WHERE engine_id='mwgp' AND kind='mwgp_command' AND code=?", (command,)).fetchone()
    if not row:
        continue
    games = '; '.join(f'{game} ({count} exécution{"s" if count > 1 else ""})' for game, count, _ in uses)
    base = (f'Exécutée par le player dans de vrais jeux convertis, joués {seconds} s chacun par un robot (tools/exec-evidence.mjs), sans erreur de page : {games}. '
            'Cela prouve que la commande s’exécute sans échec, pas que le résultat est conforme à RPG Maker.')
    promote(row[0], 'player', base, player_source, 'Preuve d’exécution sur de vrais jeux convertis')
    converter = db.execute("SELECT status FROM assessments WHERE item_id=? AND component='converter'", (row[0],)).fetchone()
    if converter and converter[0] in ('supported', 'not_applicable'):
        promote(row[0], 'pipeline', base + ' Chemin complet : données du jeu, convertisseur, manifeste, player.', player_source, 'Preuve d’exécution sur de vrais jeux convertis')
db.commit()
print('cells promoted:', moved)
