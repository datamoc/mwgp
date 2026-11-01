"""Revision : minuterie LCF 2000/2003 (10230), seconde minuterie et table Other.

Convertisseur (tools/convert-lcf.mjs via tools/lcf-operands.mjs) : la seconde
minuterie 2003 (p[5]) convertit avec son id (set/start/stop sur son propre
canal) ; l'operande Other (kind 7) lit p[5] per EasyRPG ControlVariables::Other
(0 or, 1 minuterie 1, 2 groupe, 3 sauvegardes, 4 combats, 5 victoires,
6 defaites, 7 fuites, 9 minuterie 2 ; 8 ticks MIDI et 10+ Maniac restent loud).
Player (src/player/player-core.js) : rpgExtra.timer/timer2 avec bandes
d'affichage empilees, conditions et operandes lisent la minuterie nommee,
defeatCount incremente sur defaite. Ne touche que les lignes listees ;
garde l'ancienne evaluation dans assessment_history. Relancer ne change rien
(idempotent).
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dbtools import RatingDb

rdb = RatingDb(sys.argv[1] if len(sys.argv) > 1 else None)
db, today = rdb.db, rdb.today
source, update = rdb.source, rdb.update


src = {
    'lcf': source('tools/lcf-operands.mjs', 'Operandes Control Variables LCF et seconde minuterie'),
    'player': source('src/player/player-core.js', 'Player MWGP : execution des commandes'),
}


reason = 'LCF : seconde minuterie 10230 et table Other kind 7 (p[5], Timer2, defaites)'
CONVERTER = ('Trois operations comme EasyRPG (CommandTimerOperation) : regler le temps (direct ou variable) sans demarrer, '
             'demarrer, arreter, y compris seconde minuterie (id 1, propre canal) ; branche Timer2 (kind 10) convertie. '
             'Other lit p[5] (0 or, 1 minuterie 1, 2 groupe, 3 sauvegardes, 4 combats, 5 victoires, 6 defaites, 7 fuites, 9 minuterie 2). '
             'Theia : 0 marqueur. Restent loud : ticks MIDI (8), Maniac 10+, indirect, ennemis, vehicules.')
PLAYER = ('setTimer gere set/setVariable/resume/stop sur les deux minuteries (rpgExtra.timer/timer2, bandes empilees) ; '
          'conditions et operandes lisent la minuterie nommee ; defeatCount incremente sur defaite. '
          'Couvert par test-lcf (0 marqueur) et test-player-functions (routage id, lectures) ; non eprouve en jeu reel.')
for engine in ('2000', '2003'):
    update(engine, 'event_command', 10230, 'converter', 'partial', CONVERTER, src['lcf'], reason)
    update(engine, 'event_command', 10230, 'player', 'partial', PLAYER, src['player'], reason)

db.commit()
print('changes:', rdb.changes)
