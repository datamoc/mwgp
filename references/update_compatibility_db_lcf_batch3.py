"""Revision : operandes Control Variables LCF 2000/2003 (10220), kind 5 stats acteur.

Convertisseur (tools/convert-lcf.mjs via tools/lcf-operands.mjs) : les lectures
de stats acteur (niveau, exp, pv, pm, max, parametres 6-9, equipement 10-14)
deviennent gameData.actor ; Maniac 15+ reste unsupported. Table Other (kind 7)
lue en p[5] per EasyRPG (Timer2, defaites). Ne touche que la ligne converter
des deux moteurs : les lignes player/pipeline appartiennent a la passe en
cours d'une autre session. Garde l'ancienne evaluation dans
assessment_history. Relancer ne change rien (idempotent).
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dbtools import RatingDb

rdb = RatingDb(sys.argv[1] if len(sys.argv) > 1 else None)
db, today = rdb.db, rdb.today
source, update = rdb.source, rdb.update


src = {
    'lcf': source('tools/lcf-operands.mjs', 'Operandes Control Variables LCF : constante, variable, aleatoire, compteur objet/arme/armure, stats acteur, evenement, compteurs Autre'),
}


reason = 'LCF : operandes Control Variables kind 5 (stats acteur) et table Other kind 7 (p[5], Timer2, defaites)'
CONVERTER = ('Operandes : constante, variable, aleatoire, compteur objet/arme/armure '
             '(classe via la table items), stats acteur (niveau/exp/pv/pm/max/parametres/equipement, Maniac 15+ exclu), '
             'position/face/ecran evenement, compteurs Autre lus en p[5] (or, minuterie 1, groupe, sauvegardes, combats, '
             'victoires, defaites, fuites, minuterie 2 ; ticks MIDI et 10+ Maniac restent loud) ; '
             'indirect, ennemis, vehicules et quantite equipee restent unsupported. Formes unitestees (23 cas test-lcf). '
             'Theia : 0 marqueur. Seul le convertisseur est retouche : les lignes player/pipeline appartiennent a la passe en cours.')
for engine in ('2000', '2003'):
    update(engine, 'event_command', 10220, 'converter', 'partial', CONVERTER, src['lcf'], reason)

db.commit()
print('changes:', rdb.changes)
