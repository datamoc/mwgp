"""Revision : commandes LCF 2000/2003 5001-5003, 1007/1009, 10870, 13260/13310/23310-23311.

Convertisseur (tools/convert-lcf.mjs) : menu 'load', returnToTitle, systemFlag
stockes, swapEvents, enemyAnimation et branche de combat native ; player
(src/player/player-core.js) : promptLoadGame, swapEvents et dispatch natif.
Ne touche que les lignes listees ci-dessous, plus le nouvel item MWGP
swapEvents et ses correspondances ; garde l'ancienne evaluation dans
assessment_history. Relancer ne change rien (idempotent).
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dbtools import RatingDb

rdb = RatingDb(sys.argv[1] if len(sys.argv) > 1 else None)
db, today = rdb.db, rdb.today
source, item, update = rdb.source, rdb.item, rdb.update


src = {
    'lcf': source('tools/convert-lcf.mjs', 'Convertisseur LCF : traitement reel des commandes et mouvements'),
    'player': source('src/player/player-core.js', 'Player MWGP : execution des commandes'),
    'validator': source('tools/validate-mwgp.js', 'Validateur MWGP : vocabulaire accepte'),
}


reason = 'LCF : menu load, sortie de jeu, ATB, combos, echange de positions, animation et branche de combat'
STORED = 'Stocke dans rpgExtra.system, sans consommateur dans le player.'
for engine in ('2000', '2003'):
    update(engine, 'event_command', 5001, 'converter', 'supported',
           "Converti en menu 'load' : la fenetre de fichiers, comme MV 352.", src['lcf'], reason)
    update(engine, 'event_command', 5001, 'player', 'partial',
           'promptLoadGame : la meme fenetre de fichiers que la sauvegarde ; chargement reel, non eprouve sur jeu reel.', src['player'], reason)
    update(engine, 'event_command', 5001, 'pipeline', 'partial',
           'Chemin complet existant ; verification sur un jeu reel manquante.', src['lcf'], reason)
    update(engine, 'event_command', 5002, 'converter', 'supported',
           "Converti en returnToTitle : un onglet navigateur n'a pas de processus a quitter.", src['lcf'], reason)
    update(engine, 'event_command', 5002, 'player', 'partial',
           'returnToTitle existant (retour au titre) ; le titre du jeu 2000/2003 varie.', src['player'], reason)
    update(engine, 'event_command', 5002, 'pipeline', 'partial',
           'Chemin complet existant ; verification sur un jeu reel manquante.', src['lcf'], reason)
    update(engine, 'event_command', 5003, 'converter', 'partial',
           'Converti en systemFlag atbMode=toggle (stocke) ; le runner est au tour par tour.', src['lcf'], reason)
    update(engine, 'event_command', 5003, 'player', 'partial', STORED, src['player'], reason)
    update(engine, 'event_command', 5003, 'pipeline', 'partial', 'Stockage seul.', src['lcf'], reason)
    update(engine, 'event_command', 1007, 'converter', 'partial',
           'Converti en systemFlag battleCombo (stocke) ; detail de rang de bataille 2k3.', src['lcf'], reason)
    update(engine, 'event_command', 1007, 'player', 'partial', STORED, src['player'], reason)
    update(engine, 'event_command', 1007, 'pipeline', 'partial', 'Stockage seul.', src['lcf'], reason)
    update(engine, 'event_command', 1009, 'converter', 'partial',
           'Converti en systemFlag battleCommand (stocke) ; portee acteur/groupe lue comme ChangeEquipment.', src['lcf'], reason)
    update(engine, 'event_command', 1009, 'player', 'partial', STORED, src['player'], reason)
    update(engine, 'event_command', 1009, 'pipeline', 'partial', 'Stockage seul.', src['lcf'], reason)
    update(engine, 'event_command', 10870, 'converter', 'partial',
           'Converti en swapEvents {a, b} ; la forme variable et les vehicules restent un marqueur unsupported.', src['lcf'], reason)
    update(engine, 'event_command', 10870, 'player', 'partial',
           'swapEvents : les deux personnages echangent leurs cases, comme MoveTo apparie du moteur.', src['player'], reason)
    update(engine, 'event_command', 10870, 'pipeline', 'partial',
           'Chemin complet existant ; verification sur un jeu reel manquante.', src['lcf'], reason)
    update(engine, 'event_command', 13260, 'converter', 'partial',
           'Cibles ennemies en enemyAnimation (index de troupe, -1 tous) ; les allies (2k3) restent un marqueur unsupported.', src['lcf'], reason)
    update(engine, 'event_command', 13260, 'player', 'partial',
           'enemyAnimation existant (dessine sur les sprites ennemis) ; non eprouve en bataille 2k3.', src['player'], reason)
    update(engine, 'event_command', 13260, 'pipeline', 'partial',
           'Chemin complet existant ; verification sur un jeu reel manquante.', src['lcf'], reason)
    update(engine, 'event_command', 13310, 'converter', 'partial',
           'Interrupteur/variable en if natif (ordre MV) ; agir-en-combat et flux de bataille en marqueur unsupported, bras 23310/23311 absorbes.', src['lcf'], reason)
    update(engine, 'event_command', 13310, 'player', 'partial',
           'Formes natives executees par EventRunner ; forme non reconnue : avertit et prend la branche sinon.', src['player'], reason)
    update(engine, 'event_command', 13310, 'pipeline', 'partial',
           'Chemin complet existant ; verification sur un jeu reel manquante.', src['lcf'], reason)
    for code in (23310, 23311):
        update(engine, 'event_command', code, 'converter', 'supported',
               'Bras ou fin de branche de combat : absorbe par la conversion (collectBlock).', src['lcf'], reason)
        update(engine, 'event_command', code, 'player', 'not_applicable',
               'Marqueur structurel absorbe a la conversion.', src['lcf'], reason)
        update(engine, 'event_command', code, 'pipeline', 'supported',
               "Les bras s'executent selon le resultat de la condition de bataille.", src['player'], reason)

# ---- nouvel item MWGP : swapEvents -------------------------------------------------
cur = db.execute("SELECT id FROM items WHERE engine_id='mwgp' AND kind='mwgp_command' AND code='swapEvents'").fetchone()
if cur is None:
    cur = db.execute("INSERT INTO items(engine_id,kind,code,name,applicability) VALUES ('mwgp','mwgp_command','swapEvents','Trade Event Locations','vocabulaire MWGP')").lastrowid
else:
    cur = cur[0]
for component, status, detail in (
        ('converter', 'supported', 'Produit par convert-lcf.mjs (TradeEventLocations 10870).'),
        ('player', 'partial', 'Achemine vers scene.swapEvents ; la fidelite de toutes les formes source reste a verifier.'),
        ('pipeline', 'partial', 'Converti et achemine ; verification sur un jeu reel manquante.')):
    rdb.rate(cur, component, status, detail, src['lcf'] if component != 'player' else src['player'], reason)

# ---- correspondances source -> MWGP -------------------------------------------------
MAPS = [('2000', 5001, 'menu'), ('2003', 5001, 'menu'),
        ('2000', 5002, 'returnToTitle'), ('2003', 5002, 'returnToTitle'),
        ('2000', 10870, 'swapEvents'), ('2003', 10870, 'swapEvents'),
        ('2000', 13260, 'enemyAnimation'), ('2003', 13260, 'enemyAnimation'),
        ('2000', 13310, 'if'), ('2003', 13310, 'if')]
for engine, code, target in MAPS:
    i, m = item(engine, 'event_command', code), item('mwgp', 'mwgp_command', target)
    if i and m:
        db.execute('INSERT OR IGNORE INTO command_mappings VALUES (?,?,?,?)',
                   (i, m, 'Correspondance pour une forme courante ; certaines variantes utilisent un marqueur unsupported.', src['lcf']))

db.execute("UPDATE metadata SET value=? WHERE key='last_reviewed'", (today,))
db.commit()
print('assessment rows changed:', rdb.changes)
