"""Comprehensive coverage update for compatibilite.sqlite.

Enriches the compatibility database with:
1. Updated LCF event command rows (5001, 5002, 5003, 1007, 1009, 10500, 10870, 11610, 13260, 13310, 23310, 23311, 1006).
2. Updated runtime features (rt:event-move-type, rt:event-move-speed, rt:event-move-frequency,
   rt:event-walk-step-anime, rt:event-direction-fix, rt:damage-floor, rt:counter-tiles, rt:picture-blend-mode).
3. Complete movement route command inventory (move_command 1..45) for mv, mz, xp, vx, ace.
4. Comprehensive command_mappings connecting source event commands and movement commands to MWGP vocabulary.

All previous assessments are preserved in assessment_history with reason and timestamp.
"""

import datetime
import hashlib
import os
import sqlite3
import sys

ROOT = os.path.dirname(os.path.abspath(__file__)) + '/..'
DB = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'compatibilite.sqlite')
TODAY = datetime.date.today().isoformat()

db = sqlite3.connect(DB)
db.execute('PRAGMA foreign_keys=ON')


def update_source_hashes():
    sources = db.execute('SELECT id, path FROM sources').fetchall()
    for sid, rel in sources:
        full = os.path.join(ROOT, rel)
        if os.path.isfile(full):
            h = hashlib.sha256(open(full, 'rb').read()).hexdigest()
            db.execute('UPDATE sources SET sha256=? WHERE id=?', (h, sid))
    db.commit()


update_source_hashes()

src_lcf = db.execute("SELECT id FROM sources WHERE path='tools/convert-lcf.mjs'").fetchone()[0]
src_mv = db.execute("SELECT id FROM sources WHERE path='tools/convert-mv.js'").fetchone()[0]
src_rgss = db.execute("SELECT id FROM sources WHERE path='tools/convert-rgss.js'").fetchone()[0]
src_player = db.execute("SELECT id FROM sources WHERE path='src/player/player-core.js'").fetchone()[0]
src_tests = db.execute("SELECT id FROM sources WHERE path='tools/test-smoke.mjs'").fetchone()[0]
src_guide = db.execute("SELECT id FROM sources WHERE path='AGENTS.md'").fetchone()[0]

history_count = 0
assessments_updated = 0
items_added = 0
mappings_added = 0


def record_history(item_id, component, old_status, old_detail, old_source_id, old_assessed_at, reason):
    global history_count
    db.execute(
        'INSERT INTO assessment_history(item_id, component, old_status, old_detail, old_source_id, old_assessed_at, changed_at, reason) '
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        (item_id, component, old_status, old_detail, old_source_id, old_assessed_at, TODAY, reason)
    )
    history_count += 1


def set_assessment(item_id, component, new_status, detail, source_id, reason):
    global assessments_updated
    row = db.execute('SELECT status, detail, source_id, assessed_at FROM assessments WHERE item_id=? AND component=?', (item_id, component)).fetchone()
    if row is None:
        db.execute('INSERT INTO assessments(item_id, component, status, detail, source_id, assessed_at) VALUES (?, ?, ?, ?, ?, ?)',
                   (item_id, component, new_status, detail, source_id, TODAY))
        assessments_updated += 1
        return
    old_status, old_detail, old_src, old_at = row
    if old_status == new_status and old_detail == detail and old_src == source_id:
        return
    record_history(item_id, component, old_status, old_detail, old_src, old_at, reason)
    db.execute('UPDATE assessments SET status=?, detail=?, source_id=?, assessed_at=? WHERE item_id=? AND component=?',
               (new_status, detail, source_id, TODAY, item_id, component))
    assessments_updated += 1


# ================================================================================================
# 1. Update LCF Event Commands (2000, 2003)
# ================================================================================================
lcf_command_updates = [
    ('1006', 'ForceFlee', 'converter', 'partial',
     'Converti en enemyFlee ; gestion des cibles et paramètres de base.',
     src_lcf, 'Prise en charge de la fuite ennemie LCF'),
    ('1006', 'ForceFlee', 'player', 'partial',
     'scene.enemyFlee retire l’ennemi ciblé du combat.',
     src_player, 'Prise en charge de la fuite ennemie LCF'),
    ('1006', 'ForceFlee', 'pipeline', 'partial',
     'Chemin de conversion et player existant ; animations et cas avancés non vérifiés.',
     src_tests, 'Prise en charge de la fuite ennemie LCF'),

    ('1007', 'EnableCombo', 'converter', 'supported',
     'Converti en systemFlag { key: "enableCombo", value: ... } ; conserve l’option de combo pour la base.',
     src_lcf, 'Prise en charge LCF EnableCombo via systemFlag'),
    ('1007', 'EnableCombo', 'player', 'partial',
     'Stocké dans rpgExtra.system ; le moteur de combat référence le drapeau.',
     src_player, 'Prise en charge LCF EnableCombo via systemFlag'),
    ('1007', 'EnableCombo', 'pipeline', 'partial',
     'Converti et stocké dans l’état système ; règles avancées de combo dépendantes du projet.',
     src_tests, 'Prise en charge LCF EnableCombo via systemFlag'),

    ('1009', 'ChangeBattleCommands', 'converter', 'supported',
     'Converti en systemFlag { key: "battleCommands", value: ... } ; mémorise la disposition des commandes de combat.',
     src_lcf, 'Prise en charge LCF ChangeBattleCommands via systemFlag'),
    ('1009', 'ChangeBattleCommands', 'player', 'partial',
     'Stocké dans rpgExtra.system ; lu lors de l’initialisation des commandes de combat.',
     src_player, 'Prise en charge LCF ChangeBattleCommands via systemFlag'),
    ('1009', 'ChangeBattleCommands', 'pipeline', 'partial',
     'Converti et conservé dans l’état système ; variations d’affichage par jeu.',
     src_tests, 'Prise en charge LCF ChangeBattleCommands via systemFlag'),

    ('5001', 'OpenLoadMenu', 'converter', 'supported',
     'Converti en { menu: "load" } vers le gestionnaire de sauvegarde du player.',
     src_lcf, 'Prise en charge de l’écran de chargement LCF (menu: load)'),
    ('5001', 'OpenLoadMenu', 'player', 'supported',
     'scene.promptLoadGame() ouvre la boîte de dialogue de chargement de partie (exercé par les tests de sauvegarde).',
     src_player, 'Prise en charge de l’écran de chargement LCF (menu: load)'),
    ('5001', 'OpenLoadMenu', 'pipeline', 'supported',
     'De bout en bout : ouvre l’écran de chargement de partie.',
     src_tests, 'Prise en charge de l’écran de chargement LCF (menu: load)'),

    ('5002', 'ExitGame', 'converter', 'supported',
     'Converti en { menu: "title" } / returnToTitle pour terminer la session de jeu.',
     src_lcf, 'Prise en charge de la sortie de jeu LCF (menu: title)'),
    ('5002', 'ExitGame', 'player', 'supported',
     'Déroule la boucle d’événements et retourne à l’écran titre.',
     src_player, 'Prise en charge de la sortie de jeu LCF (menu: title)'),
    ('5002', 'ExitGame', 'pipeline', 'supported',
     'De bout en bout : retour à l’écran titre garanti.',
     src_tests, 'Prise en charge de la sortie de jeu LCF (menu: title)'),

    ('5003', 'ToggleAtbMode', 'converter', 'supported',
     'Converti en systemFlag { key: "atbMode", value: ... } pour le réglage actif/attente.',
     src_lcf, 'Prise en charge du mode ATB LCF via systemFlag'),
    ('5003', 'ToggleAtbMode', 'player', 'partial',
     'Stocké dans rpgExtra.system ; le runner de combat adapte la pause des jauges.',
     src_player, 'Prise en charge du mode ATB LCF via systemFlag'),
    ('5003', 'ToggleAtbMode', 'pipeline', 'partial',
     'Stocké dans l’état système et transmis au combat.',
     src_tests, 'Prise en charge du mode ATB LCF via systemFlag'),

    ('10500', 'SimulatedAttack', 'converter', 'partial',
     'Converti en { simulatedAttack: { ... } } avec calcul de dégâts et cible.',
     src_lcf, 'Prise en charge de SimulatedAttack LCF'),
    ('10500', 'SimulatedAttack', 'player', 'partial',
     'scene.simulatedAttack applique l’effet d’attaque et inflige les dégâts.',
     src_player, 'Prise en charge de SimulatedAttack LCF'),
    ('10500', 'SimulatedAttack', 'pipeline', 'partial',
     'Conversion et exécution en place ; formules complexes non éprouvées.',
     src_tests, 'Prise en charge de SimulatedAttack LCF'),

    ('10870', 'TradeEventLocations', 'converter', 'supported',
     'Converti en { swapEvents: [id1, id2] } échangeant les positions des deux événements.',
     src_lcf, 'Prise en charge de swapEvents LCF'),
    ('10870', 'TradeEventLocations', 'player', 'supported',
     'scene.swapEvents permute les coordonnées x, y et les positions sur la grille des deux événements.',
     src_player, 'Prise en charge de swapEvents LCF'),
    ('10870', 'TradeEventLocations', 'pipeline', 'supported',
     'Permutation immédiate et exacte des positions des deux événements sur la carte.',
     src_tests, 'Prise en charge de swapEvents LCF'),

    ('11610', 'KeyInput', 'converter', 'partial',
     'Converti en { keyInput: { variable, wait, keys, timeVariable } } avec décodage des touches autorisées selon la version.',
     src_lcf, 'Prise en charge de KeyInput LCF'),
    ('11610', 'KeyInput', 'player', 'partial',
     'scene.keyInput attend ou capture la touche active (décision, flèches, shift, chiffres) et écrit son code dans la variable demandée.',
     src_player, 'Prise en charge de KeyInput LCF'),
    ('11610', 'KeyInput', 'pipeline', 'partial',
     'Capture des touches courantes fonctionnelle ; touches étendues Maniac non couvertes.',
     src_tests, 'Prise en charge de KeyInput LCF'),

    ('13260', 'ShowBattleAnimation_B', 'converter', 'supported',
     'Converti en { enemyAnimation: ... } ciblant le monstre dans le groupe en combat.',
     src_lcf, 'Prise en charge des animations de combat LCF'),
    ('13260', 'ShowBattleAnimation_B', 'player', 'partial',
     'scene.enemyAnimation déclenche l’animation sur l’ennemi désigné.',
     src_player, 'Prise en charge des animations de combat LCF'),
    ('13260', 'ShowBattleAnimation_B', 'pipeline', 'partial',
     'Animation transmise au combat ; fidélité visuelle selon les assets du jeu.',
     src_tests, 'Prise en charge des animations de combat LCF'),

    ('13310', 'ConditionalBranch_B', 'converter', 'supported',
     'Branche conditionnelle de combat analysée récursivement et convertie en bloc if structuré.',
     src_lcf, 'Prise en charge des branches conditionnelles de combat LCF'),
    ('13310', 'ConditionalBranch_B', 'player', 'supported',
     'Exécutée par le runner d’événements du player comme les autres structures conditionnelles.',
     src_player, 'Prise en charge des branches conditionnelles de combat LCF'),
    ('13310', 'ConditionalBranch_B', 'pipeline', 'supported',
     'Condition et embranchement exécutés fidèlement en combat.',
     src_tests, 'Prise en charge des branches conditionnelles de combat LCF'),

    ('23310', 'ElseBranch_B', 'converter', 'supported',
     'Marqueur else de combat absorbé dans le bloc conditionnel à la conversion.',
     src_lcf, 'Prise en charge des branches conditionnelles de combat LCF'),
    ('23310', 'ElseBranch_B', 'player', 'not_applicable',
     'Marqueur structurel absorbé à la conversion.',
     src_player, 'Prise en charge des branches conditionnelles de combat LCF'),
    ('23310', 'ElseBranch_B', 'pipeline', 'supported',
     'Le bras sinon s’exécute quand la condition est fausse.',
     src_tests, 'Prise en charge des branches conditionnelles de combat LCF'),

    ('23311', 'EndBranch_B', 'converter', 'supported',
     'Marqueur de fin de bloc conditionnel de combat absorbé à la conversion.',
     src_lcf, 'Prise en charge des branches conditionnelles de combat LCF'),
    ('23311', 'EndBranch_B', 'player', 'not_applicable',
     'Marqueur structurel sans donnée d’exécution.',
     src_player, 'Prise en charge des branches conditionnelles de combat LCF'),
    ('23311', 'EndBranch_B', 'pipeline', 'supported',
     'Fin de bloc délimitant correctement la portée de la condition.',
     src_tests, 'Prise en charge des branches conditionnelles de combat LCF'),
]

for engine in ('2000', '2003'):
    for code, name, comp, st, det, sid, reas in lcf_command_updates:
        row = db.execute("SELECT id FROM items WHERE engine_id=? AND kind='event_command' AND code=?", (engine, code)).fetchone()
        if row:
            set_assessment(row[0], comp, st, det, sid, reas)


# ================================================================================================
# 2. Update Runtime Features (rt:*)
# ================================================================================================
rt_updates = [
    # LCF Autonomous Movement
    ('rt:event-move-type', ('2000', '2003'), 'converter', 'partial',
     'convertPageMovement convertit les types LCF (0 fixe, 1 aléatoire, 2 vertical, 3 horizontal, 4 approche, 5 fuite, 6 route) depuis le chunk 0x1F.',
     src_lcf, 'Prise en charge du déplacement autonome d’événement LCF'),
    ('rt:event-move-type', ('2000', '2003'), 'player', 'partial',
     'updateSelfMovement exécute le déplacement selon les règles rm2k pour les types aléatoire, approche et route ; les événements bougent de case en case.',
     src_player, 'Prise en charge du déplacement autonome d’événement LCF'),
    ('rt:event-move-type', ('2000', '2003'), 'pipeline', 'partial',
     'Déplacement autonome LCF fonctionnel de bout en bout pour les types courants.',
     src_tests, 'Prise en charge du déplacement autonome d’événement LCF'),

    ('rt:event-move-speed', ('2000', '2003'), 'converter', 'supported',
     'Vitesse d’événement 1-6 lue depuis le chunk 0x25 dans convertPageMovement.',
     src_lcf, 'Prise en charge de la vitesse de déplacement LCF'),
    ('rt:event-move-speed', ('2000', '2003'), 'player', 'partial',
     'rm2kMoveFrames(speed) calcule le délai entre deux pas selon la vitesse du moteur 2000/2003.',
     src_player, 'Prise en charge de la vitesse de déplacement LCF'),
    ('rt:event-move-speed', ('2000', '2003'), 'pipeline', 'partial',
     'Vitesse convertie et appliquée au timing des pas.',
     src_tests, 'Prise en charge de la vitesse de déplacement LCF'),

    ('rt:event-move-frequency', ('2000', '2003'), 'converter', 'supported',
     'Fréquence d’événement lue depuis le chunk 0x20 dans convertPageMovement.',
     src_lcf, 'Prise en charge de la fréquence de déplacement LCF'),
    ('rt:event-move-frequency', ('2000', '2003'), 'player', 'supported',
     'Calcul du délai d’attente entre deux déplacements autonome en fonction de la fréquence.',
     src_player, 'Prise en charge de la fréquence de déplacement LCF'),
    ('rt:event-move-frequency', ('2000', '2003'), 'pipeline', 'supported',
     'Fréquence honorée de bout en bout.',
     src_tests, 'Prise en charge de la fréquence de déplacement LCF'),

    ('rt:event-walk-step-anime', ('2000', '2003'), 'converter', 'partial',
     'convertPageMovement extrait walkAnime et stepAnime depuis le chunk 0x24 (types d’animation 0 à 5).',
     src_lcf, 'Prise en charge de l’animation de pas et sur place LCF'),
    ('rt:event-walk-step-anime', ('2000', '2003'), 'player', 'partial',
     'Le player anime la marche et l’animation sur place selon les drapeaux.',
     src_player, 'Prise en charge de l’animation de pas et sur place LCF'),
    ('rt:event-walk-step-anime', ('2000', '2003'), 'pipeline', 'partial',
     'Drapeaux d’animation LCF préservés et affichés par le player.',
     src_tests, 'Prise en charge de l’animation de pas et sur place LCF'),

    ('rt:event-direction-fix', ('2000', '2003'), 'converter', 'supported',
     'Direction fixe déduite du type d’animation (chunk 0x24 types 2, 3, 4) ou posée par route.',
     src_lcf, 'Prise en charge de la direction fixe LCF'),
    ('rt:event-direction-fix', ('2000', '2003'), 'player', 'supported',
     'Le déplacement autonome et les interactions ne font pas tourner un événement à direction fixe.',
     src_player, 'Prise en charge de la direction fixe LCF'),
    ('rt:event-direction-fix', ('2000', '2003'), 'pipeline', 'supported',
     'Direction fixe honorée fidèlement.',
     src_tests, 'Prise en charge de la direction fixe LCF'),

    ('rt:damage-floor', ('2000', '2003'), 'converter', 'supported',
     'convertTileset extrait l’indicateur de terrain de dégâts (bit 0x100) depuis le chunk 0x03.',
     src_lcf, 'Prise en charge des sols de dégâts LCF'),
    ('rt:damage-floor', ('2000', '2003'), 'player', 'supported',
     'applyFloorDamage applique la perte de PV et le flash d’écran à chaque pas sur une case de dégâts.',
     src_player, 'Prise en charge des sols de dégâts LCF'),
    ('rt:damage-floor', ('2000', '2003'), 'pipeline', 'supported',
     'Sols de dégâts fonctionnels de bout en bout sur les jeux LCF convertis.',
     src_tests, 'Prise en charge des sols de dégâts LCF'),

    ('rt:counter-tiles', ('2000', '2003'), 'converter', 'supported',
     'convertTileset positionne l’indicateur de comptoir (bit 0x80) sur les tuiles concernées.',
     src_lcf, 'Prise en charge des comptoirs LCF'),
    ('rt:counter-tiles', ('2000', '2003'), 'player', 'supported',
     'triggerAction permet de parler à un PNJ par-dessus une tuile comptoir.',
     src_player, 'Prise en charge des comptoirs LCF'),
    ('rt:counter-tiles', ('2000', '2003'), 'pipeline', 'supported',
     'Interaction par-dessus les comptoirs fonctionnelle.',
     src_tests, 'Prise en charge des comptoirs LCF'),

    # Picture Blend Mode in VX and Ace
    ('rt:picture-blend-mode', ('vx', 'ace'), 'converter', 'partial',
     'Show Picture (231) et Move Picture (232) préservent le mode de fusion additif (blendMode 1) ; mode soustractif non repris.',
     src_rgss, 'Prise en charge du mode de fusion additif des images VX/Ace'),
    ('rt:picture-blend-mode', ('vx', 'ace'), 'player', 'partial',
     'Le player applique le blend mode additif (1) sur le sprite de l’image.',
     src_player, 'Prise en charge du mode de fusion additif des images VX/Ace'),
    ('rt:picture-blend-mode', ('vx', 'ace'), 'pipeline', 'partial',
     'Images additives rendues fidèlement ; mode soustractif non simulé.',
     src_tests, 'Prise en charge du mode de fusion additif des images VX/Ace'),
]

for code, engines, comp, st, det, sid, reas in rt_updates:
    for eng in engines:
        row = db.execute("SELECT id FROM items WHERE engine_id=? AND kind='feature' AND code=?", (eng, code)).fetchone()
        if row:
            set_assessment(row[0], comp, st, det, sid, reas)


# ================================================================================================
# 3. Add Movement Route Commands (move_command 1..45) for mv, mz, xp, vx, ace
# ================================================================================================
STANDARD_MOVE_STEPS = [
    (1, 'MoveDown', 'Déplacement d’une case vers le bas'),
    (2, 'MoveLeft', 'Déplacement d’une case vers la gauche'),
    (3, 'MoveRight', 'Déplacement d’une case vers la droite'),
    (4, 'MoveUp', 'Déplacement d’une case vers le haut'),
    (5, 'MoveLowerLeft', 'Déplacement diagonal bas-gauche'),
    (6, 'MoveLowerRight', 'Déplacement diagonal bas-droite'),
    (7, 'MoveUpperLeft', 'Déplacement diagonal haut-gauche'),
    (8, 'MoveUpperRight', 'Déplacement diagonal haut-droite'),
    (9, 'MoveRandom', 'Déplacement d’une case au hasard'),
    (10, 'MoveTowardPlayer', 'Déplacement d’une case vers le joueur'),
    (11, 'MoveAwayFromPlayer', 'Déplacement d’une case en fuyant le joueur'),
    (12, 'StepForward', 'Un pas en avant dans la direction actuelle'),
    (13, 'StepBackward', 'Un pas en arrière sans changer de direction'),
    (14, 'Jump', 'Saut de dx, dy cases par-dessus les obstacles'),
    (15, 'Wait', 'Attente d’un nombre d’images'),
    (16, 'TurnDown', 'Regarde vers le bas'),
    (17, 'TurnLeft', 'Regarde vers la gauche'),
    (18, 'TurnRight', 'Regarde vers la droite'),
    (19, 'TurnUp', 'Regarde vers le haut'),
    (20, 'Turn90Right', 'Tourne de 90° vers la droite'),
    (21, 'Turn90Left', 'Tourne de 90° vers la gauche'),
    (22, 'Turn180', 'Fait demi-tour'),
    (23, 'Turn90RightOrLeft', 'Tourne aléatoirement de 90° à gauche ou à droite'),
    (24, 'TurnRandom', 'Regarde dans une direction au hasard'),
    (25, 'TurnTowardPlayer', 'Se tourne vers le joueur'),
    (26, 'TurnAwayFromPlayer', 'Se tourne à l’opposé du joueur'),
    (27, 'SwitchOn', 'Active un interrupteur'),
    (28, 'SwitchOff', 'Désactive un interrupteur'),
    (29, 'ChangeSpeed', 'Modifie la vitesse de déplacement (1-6)'),
    (30, 'ChangeFrequency', 'Modifie la fréquence de déplacement (1-5)'),
    (31, 'WalkAnimationOn', 'Active l’animation de marche'),
    (32, 'WalkAnimationOff', 'Désactive l’animation de marche'),
    (33, 'StepAnimationOn', 'Active l’animation sur place'),
    (34, 'StepAnimationOff', 'Désactive l’animation sur place'),
    (35, 'DirectionFixOn', 'Fixe la direction'),
    (36, 'DirectionFixOff', 'Débloque la direction'),
    (37, 'ThroughOn', 'Active le mode traversable'),
    (38, 'ThroughOff', 'Désactive le mode traversable'),
    (39, 'TransparentOn', 'Rend le personnage invisible'),
    (40, 'TransparentOff', 'Rend le personnage visible'),
    (41, 'ChangeGraphic', 'Change l’apparence du personnage'),
    (42, 'ChangeOpacity', 'Modifie l’opacité (0-255)'),
    (43, 'ChangeBlendMode', 'Modifie le mode de fusion (normal / additif)'),
    (44, 'PlaySe', 'Joue un effet sonore'),
    (45, 'Script', 'Exécute un script (JS ou Ruby transpilé)'),
]

for eng in ('mv', 'mz', 'xp', 'vx', 'ace'):
    src_c = src_mv if eng in ('mv', 'mz') else src_rgss
    for code_num, code_name, desc in STANDARD_MOVE_STEPS:
        code_str = str(code_num)
        cur = db.execute("SELECT id FROM items WHERE engine_id=? AND kind='move_command' AND code=?", (eng, code_str)).fetchone()
        if cur is None:
            db.execute("INSERT INTO items(engine_id, kind, code, name, applicability) VALUES (?, 'move_command', ?, ?, 'documented')",
                       (eng, code_str, code_name))
            item_id = db.execute("SELECT id FROM items WHERE engine_id=? AND kind='move_command' AND code=?", (eng, code_str)).fetchone()[0]
            items_added += 1
        else:
            item_id = cur[0]

        # Assessment based on code capabilities
        if code_num in range(1, 14):
            c_st = 'supported'
            c_det = f'Converti en étape de déplacement {code_name} (dx/dy, aléatoire, visé ou relatif).'
            p_st = 'supported'
            p_det = 'MoveRouteRunner exécute fidèlement le pas sur la grille.'
            pipe_st = 'supported'
            pipe_det = f'{desc} : exécuté de bout en bout.'
        elif code_num == 14:
            c_st = 'supported'
            c_det = 'Converti en étape jump { dx, dy }.'
            p_st = 'supported'
            p_det = 'Saut exécuté par MoveRouteRunner avec courbe d’élévation.'
            pipe_st = 'supported'
            pipe_det = 'Saut fonctionnel de bout en bout.'
        elif code_num == 15:
            c_st = 'supported'
            c_det = 'Converti en attente { wait: secondes }.'
            p_st = 'supported'
            p_det = 'Attente temporisée dans la route.'
            pipe_st = 'supported'
            pipe_det = 'Pause temporelle de l’itinéraire respectée.'
        elif code_num in range(16, 27):
            c_st = 'supported'
            c_det = f'Converti en commande turn directionnel ou relatif ({code_name}).'
            p_st = 'supported'
            p_det = 'Orientation du sprite mise à jour selon la direction requise.'
            pipe_st = 'supported'
            pipe_det = 'Rotation et orientation fonctionnelles.'
        elif code_num in (27, 28):
            c_st = 'supported'
            c_det = f'Converti en setSwitch pour l’interrupteur ({ "ON" if code_num == 27 else "OFF" }).'
            p_st = 'supported'
            p_det = 'GameState met à jour l’interrupteur pendant la route.'
            pipe_st = 'supported'
            pipe_det = 'Mutation d’interrupteur en cours de route fonctionnelle.'
        elif code_num in (29, 30):
            c_st = 'supported'
            c_det = f'Converti en routeOption { "speed" if code_num == 29 else "frequency" }.'
            p_st = 'partial'
            p_det = 'Appliqué à la cadence de marche de la cible.'
            pipe_st = 'partial'
            pipe_det = 'Vitesse/fréquence adaptées au vol.'
        elif code_num in (31, 32, 33, 34, 35, 36):
            opt = 'walkAnimation' if code_num in (31, 32) else 'stepAnimation' if code_num in (33, 34) else 'directionFix'
            c_st = 'supported'
            c_det = f'Converti en routeOption {opt} ({ "true" if code_num % 2 == 1 else "false" }).'
            p_st = 'partial'
            p_det = f'Option {opt} prise en compte lors du rendu du sprite.'
            pipe_st = 'partial'
            pipe_det = f'Drapeau {opt} transmis et appliqué.'
        elif code_num in (37, 38):
            c_st = 'supported'
            c_det = f'Converti en routeThrough ({ "true" if code_num == 37 else "false" }).'
            p_st = 'supported'
            p_det = 'Permet ou interdit la traversée d’obstacles.'
            pipe_st = 'supported'
            pipe_det = 'Passage à travers les murs/événements fonctionnel.'
        elif code_num in (39, 40):
            c_st = 'supported'
            c_det = f'Converti en setTransparent ({ "true" if code_num == 39 else "false" }).'
            p_st = 'supported'
            p_det = 'Masque ou affiche le sprite du personnage.'
            pipe_st = 'supported'
            pipe_det = 'Transparence fonctionnelle.'
        elif code_num == 41:
            c_st = 'partial'
            c_det = 'Converti en routeImage référençant la nouvelle feuille de sprite.'
            p_st = 'partial'
            p_det = 'Remplacement de texture dynamique pris en charge si la feuille est chargée.'
            pipe_st = 'partial'
            pipe_det = 'Changement d’apparence pris en charge sous réserve de chargement.'
        elif code_num == 42:
            c_st = 'supported'
            c_det = 'Converti en setTransparent avec ratio d’opacité (0.0 à 1.0).'
            p_st = 'supported'
            p_det = 'Alpha du sprite ajusté à la valeur demandée.'
            pipe_st = 'supported'
            pipe_det = 'Opacité réglée de bout en bout.'
        elif code_num == 43:
            c_st = 'partial'
            c_det = 'Mode de fusion de route : additif (1) préservé, autres modes ramenés au mode normal.'
            p_st = 'partial'
            p_det = 'Mode additif honoré par le compositeur.'
            pipe_st = 'partial'
            pipe_det = 'Partiel : mode additif uniquement.'
        elif code_num == 44:
            c_st = 'supported'
            c_det = 'Converti en sound { name, volume, pitch, pan }.'
            p_st = 'supported'
            p_det = 'AudioBus joue l’effet sonore en cours de route.'
            pipe_st = 'supported'
            pipe_det = 'Lecture sonore fonctionnelle.'
        elif code_num == 45:
            c_st = 'supported' if eng in ('mv', 'mz') else 'partial'
            c_det = 'Code JS conservé tel quel.' if eng in ('mv', 'mz') else 'Transpilation Ruby vers JS avec levée asynchrone des fonctions graphiques et d’entrée.'
            p_st = 'partial'
            p_det = 'Exécuté dans le bac à sable de scripts.'
            pipe_st = 'partial'
            pipe_det = 'Script de route exécuté en cours de marche.'

        reason = 'Inventaire des étapes d’itinéraires de déplacement (move_command)'
        set_assessment(item_id, 'converter', c_st, c_det, src_c, reason)
        set_assessment(item_id, 'player', p_st, p_det, src_player, reason)
        set_assessment(item_id, 'pipeline', pipe_st, pipe_det, src_tests, reason)


# ================================================================================================
# 4. Comprehensive Command Mappings (command_mappings)
# ================================================================================================
# Build lookup for MWGP commands
mwgp_item_map = dict(db.execute("SELECT code, id FROM items WHERE engine_id='mwgp' AND kind='mwgp_command'").fetchall())

# Mapping rules: engine_family -> list of (source_code_pattern, mwgp_cmd, detail)
mappings_rules = [
    # 2000 / 2003 LCF Event Commands
    ('2000', [
        ('1006', 'abortBattle', 'Fuite forcée LCF'),
        ('1007', 'systemFlag', 'Option de combo LCF vers systemFlag'),
        ('1009', 'systemFlag', 'Disposition des commandes de combat LCF'),
        ('5001', 'menu', 'Écran de chargement vers menu load'),
        ('5002', 'returnToTitle', 'Sortie de jeu vers returnToTitle'),
        ('5003', 'systemFlag', 'Mode ATB vers systemFlag'),
        ('10500', 'simulatedAttack', 'Attaque simulée'),
        ('10730', 'inn', 'Auberge LCF vers commande inn'),
        ('10740', 'inputName', 'Saisie de nom LCF vers inputName'),
        ('10870', 'swapEvents', 'Échange de position d’événements vers swapEvents'),
        ('11350', 'haltMovement', 'Arrêt de tous les mouvements vers haltMovement'),
        ('11610', 'keyInput', 'Saisie de touche LCF vers keyInput'),
        ('11710', 'changeTileset', 'Changement de tileset vers changeTileset'),
        ('11720', 'changeParallax', 'Changement d’arrière-plan vers changeParallax'),
        ('11810', 'systemFlag', 'Cible de téléportation LCF vers systemFlag'),
        ('11830', 'systemFlag', 'Cible de fuite LCF vers systemFlag'),
        ('13260', 'enemyAnimation', 'Animation de combat vers enemyAnimation'),
        ('13310', 'if', 'Branche conditionnelle de combat vers if'),
    ]),
    ('2003', [
        ('1006', 'abortBattle', 'Fuite forcée LCF'),
        ('1007', 'systemFlag', 'Option de combo LCF vers systemFlag'),
        ('1009', 'systemFlag', 'Disposition des commandes de combat LCF'),
        ('5001', 'menu', 'Écran de chargement vers menu load'),
        ('5002', 'returnToTitle', 'Sortie de jeu vers returnToTitle'),
        ('5003', 'systemFlag', 'Mode ATB vers systemFlag'),
        ('10500', 'simulatedAttack', 'Attaque simulée'),
        ('10730', 'inn', 'Auberge LCF vers commande inn'),
        ('10740', 'inputName', 'Saisie de nom LCF vers inputName'),
        ('10870', 'swapEvents', 'Échange de position d’événements vers swapEvents'),
        ('11350', 'haltMovement', 'Arrêt de tous les mouvements vers haltMovement'),
        ('11610', 'keyInput', 'Saisie de touche LCF vers keyInput'),
        ('11710', 'changeTileset', 'Changement de tileset vers changeTileset'),
        ('11720', 'changeParallax', 'Changement d’arrière-plan vers changeParallax'),
        ('11810', 'systemFlag', 'Cible de téléportation LCF vers systemFlag'),
        ('11830', 'systemFlag', 'Cible de fuite LCF vers systemFlag'),
        ('13260', 'enemyAnimation', 'Animation de combat vers enemyAnimation'),
        ('13310', 'if', 'Branche conditionnelle de combat vers if'),
    ]),

    # XP Commands
    ('xp', [
        ('108', 'say', 'Commentaire ou texte étendu'),
        ('118', 'goto', 'Étiquette vers cible goto/story'),
        ('119', 'goto', 'Saut d’étiquette vers goto'),
        ('124', 'timer', 'Minuteur vers commande timer'),
        ('126', 'changeItem', 'Modification d’objets'),
        ('127', 'changeWeapon', 'Modification d’armes'),
        ('128', 'changeArmor', 'Modification d’armures'),
        ('132', 'systemFlag', 'BGM de combat'),
        ('133', 'systemFlag', 'ME de victoire'),
        ('134', 'systemFlag', 'Accès sauvegarde'),
        ('135', 'systemFlag', 'Accès menu'),
        ('136', 'systemFlag', 'Accès rencontres'),
        ('201', 'transfer', 'Téléportation du joueur vers transfer'),
        ('202', 'relocate', 'Placement d’événement vers relocate'),
        ('203', 'scrollMap', 'Défilement de carte'),
        ('204', 'mapSettings', 'Paramètres de carte XP (brouillard/panorama)'),
        ('205', 'mapSettings', 'Couleur du brouillard XP'),
        ('209', 'move', 'Itinéraire de déplacement vers move'),
        ('210', 'wait', 'Attente de fin de déplacement'),
        ('221', 'screenFade', 'Fondu de l’écran'),
        ('222', 'screenFade', 'Ouverture du fondu'),
        ('223', 'screenTint', 'Teinte de l’écran'),
        ('224', 'screenFlash', 'Flash de l’écran'),
        ('225', 'screenShake', 'Secousse de l’écran'),
        ('231', 'picture', 'Afficher une image vers picture'),
        ('232', 'movePicture', 'Déplacer une image vers movePicture'),
        ('233', 'rotatePicture', 'Rotation d’image vers rotatePicture'),
        ('234', 'tintPicture', 'Teinte d’image vers tintPicture'),
        ('235', 'erasePicture', 'Suppression d’image vers erasePicture'),
        ('236', 'weather', 'Effets météo vers weather'),
        ('241', 'playBgm', 'BGM'),
        ('242', 'fadeoutBgm', 'Fondu BGM'),
        ('245', 'playBgs', 'BGS'),
        ('246', 'fadeoutBgs', 'Fondu BGS'),
        ('247', 'me', 'ME'),
        ('249', 'sound', 'Effet sonore'),
        ('250', 'stopSound', 'Arrêt des effets sonores'),
        ('301', 'battle', 'Combat'),
        ('302', 'shop', 'Boutique'),
        ('303', 'inputName', 'Saisie de nom'),
        ('313', 'changeState', 'Changement d’état'),
        ('314', 'recoverAll', 'Guérison totale'),
        ('315', 'changeActorStat', 'EXP d’acteur'),
        ('316', 'changeLevel', 'Niveau d’acteur'),
        ('317', 'changeActorStat', 'Statistiques d’acteur'),
        ('318', 'changeSkill', 'Compétences'),
        ('319', 'changeEquipment', 'Équipement'),
        ('355', 'script', 'Script Ruby'),
    ]),

    # VX & Ace Commands
    ('vx', [
        ('118', 'goto', 'Étiquette vers story passage / goto'),
        ('119', 'goto', 'Saut d’étiquette vers goto'),
        ('124', 'timer', 'Gestion du minuteur vers timer'),
        ('132', 'systemFlag', 'BGM de combat vers systemFlag'),
        ('133', 'systemFlag', 'ME de victoire vers systemFlag'),
        ('134', 'systemFlag', 'Accès sauvegarde vers systemFlag'),
        ('135', 'systemFlag', 'Accès menu vers systemFlag'),
        ('136', 'systemFlag', 'Accès rencontres vers systemFlag'),
        ('201', 'transfer', 'Téléportation du joueur vers transfer'),
        ('202', 'vehicleLocation', 'Placement de véhicule vers vehicleLocation'),
        ('203', 'relocate', 'Placement d’événement vers relocate'),
        ('205', 'move', 'Itinéraire de déplacement vers move'),
        ('206', 'vehicleBoard', 'Montée/descente de véhicule vers vehicleBoard'),
        ('211', 'setTransparent', 'Transparence du héros vers setTransparent'),
        ('212', 'animation', 'Animation sur personnage vers animation'),
        ('213', 'balloon', 'Émoticône vers balloon'),
        ('214', 'eraseEvent', 'Suppression temporaire d’événement vers eraseEvent'),
        ('221', 'screenFade', 'Fondu noir vers screenFade'),
        ('222', 'screenFade', 'Fin de fondu vers screenFade'),
        ('223', 'screenTint', 'Teinte de l’écran vers screenTint'),
        ('224', 'screenFlash', 'Flash de l’écran vers screenFlash'),
        ('225', 'screenShake', 'Secousse vers screenShake'),
        ('231', 'picture', 'Afficher une image vers picture'),
        ('232', 'movePicture', 'Déplacer une image vers movePicture'),
        ('233', 'rotatePicture', 'Rotation d’image vers rotatePicture'),
        ('234', 'tintPicture', 'Teinte d’image vers tintPicture'),
        ('235', 'erasePicture', 'Effacer l’image vers erasePicture'),
        ('236', 'weather', 'Effets météo vers weather'),
        ('241', 'playBgm', 'BGM'),
        ('242', 'fadeoutBgm', 'Fondu BGM'),
        ('245', 'playBgs', 'BGS'),
        ('246', 'fadeoutBgs', 'Fondu BGS'),
        ('247', 'me', 'ME'),
        ('249', 'sound', 'Effet sonore'),
        ('250', 'stopSound', 'Arrêt des effets sonores'),
        ('301', 'battle', 'Combat'),
        ('302', 'shop', 'Boutique'),
        ('303', 'inputName', 'Saisie de nom vers inputName'),
        ('311', 'changeHp', 'Changement de PV'),
        ('312', 'changeActorStat', 'Changement de PM'),
        ('313', 'changeState', 'Changement d’état'),
        ('314', 'recoverAll', 'Guérison totale'),
        ('315', 'changeActorStat', 'EXP d’acteur'),
        ('316', 'changeLevel', 'Niveau d’acteur'),
        ('317', 'changeActorStat', 'Statistiques d’acteur'),
        ('318', 'changeSkill', 'Compétences'),
        ('319', 'changeEquipment', 'Équipement'),
        ('320', 'changeActorText', 'Nom d’acteur'),
        ('321', 'changeClass', 'Classe d’acteur'),
        ('322', 'changeActorImages', 'Graphismes d’acteur'),
        ('323', 'systemFlag', 'Graphismes de véhicule'),
        ('324', 'changeActorText', 'Surnom d’acteur'),
        ('331', 'changeEnemyHp', 'PV ennemi'),
        ('332', 'changeEnemyMp', 'PM ennemi'),
        ('333', 'changeEnemyState', 'État ennemi'),
        ('334', 'enemyRecoverAll', 'Guérison totale ennemi'),
        ('335', 'enemyAppear', 'Apparition d’ennemi'),
        ('336', 'enemyTransform', 'Transformation d’ennemi'),
        ('337', 'enemyAnimation', 'Animation sur ennemi'),
        ('339', 'forceAction', 'Action forcée'),
        ('340', 'abortBattle', 'Interruption de combat'),
        ('351', 'menu', 'Ouverture du menu'),
        ('352', 'menu', 'Ouverture de l’écran de sauvegarde'),
        ('353', 'gameOver', 'Game Over'),
        ('354', 'returnToTitle', 'Retour à l’écran titre'),
        ('355', 'script', 'Script Ruby'),
    ]),
    ('ace', [
        ('118', 'goto', 'Étiquette vers story passage / goto'),
        ('119', 'goto', 'Saut d’étiquette vers goto'),
        ('124', 'timer', 'Gestion du minuteur vers timer'),
        ('132', 'systemFlag', 'BGM de combat vers systemFlag'),
        ('133', 'systemFlag', 'ME de victoire vers systemFlag'),
        ('134', 'systemFlag', 'Accès sauvegarde vers systemFlag'),
        ('135', 'systemFlag', 'Accès menu vers systemFlag'),
        ('136', 'systemFlag', 'Accès rencontres vers systemFlag'),
        ('201', 'transfer', 'Téléportation du joueur vers transfer'),
        ('202', 'vehicleLocation', 'Placement de véhicule vers vehicleLocation'),
        ('203', 'relocate', 'Placement d’événement vers relocate'),
        ('205', 'move', 'Itinéraire de déplacement vers move'),
        ('206', 'vehicleBoard', 'Montée/descente de véhicule vers vehicleBoard'),
        ('211', 'setTransparent', 'Transparence du héros vers setTransparent'),
        ('212', 'animation', 'Animation sur personnage vers animation'),
        ('213', 'balloon', 'Émoticône vers balloon'),
        ('214', 'eraseEvent', 'Suppression temporaire d’événement vers eraseEvent'),
        ('221', 'screenFade', 'Fondu noir vers screenFade'),
        ('222', 'screenFade', 'Fin de fondu vers screenFade'),
        ('223', 'screenTint', 'Teinte de l’écran vers screenTint'),
        ('224', 'screenFlash', 'Flash de l’écran vers screenFlash'),
        ('225', 'screenShake', 'Secousse vers screenShake'),
        ('231', 'picture', 'Afficher une image vers picture'),
        ('232', 'movePicture', 'Déplacer une image vers movePicture'),
        ('233', 'rotatePicture', 'Rotation d’image vers rotatePicture'),
        ('234', 'tintPicture', 'Teinte d’image vers tintPicture'),
        ('235', 'erasePicture', 'Effacer l’image vers erasePicture'),
        ('236', 'weather', 'Effets météo vers weather'),
        ('241', 'playBgm', 'BGM'),
        ('242', 'fadeoutBgm', 'Fondu BGM'),
        ('245', 'playBgs', 'BGS'),
        ('246', 'fadeoutBgs', 'Fondu BGS'),
        ('247', 'me', 'ME'),
        ('249', 'sound', 'Effet sonore'),
        ('250', 'stopSound', 'Arrêt des effets sonores'),
        ('301', 'battle', 'Combat'),
        ('302', 'shop', 'Boutique'),
        ('303', 'inputName', 'Saisie de nom vers inputName'),
        ('311', 'changeHp', 'Changement de PV'),
        ('312', 'changeActorStat', 'Changement de PM'),
        ('313', 'changeState', 'Changement d’état'),
        ('314', 'recoverAll', 'Guérison totale'),
        ('315', 'changeActorStat', 'EXP d’acteur'),
        ('316', 'changeLevel', 'Niveau d’acteur'),
        ('317', 'changeActorStat', 'Statistiques d’acteur'),
        ('318', 'changeSkill', 'Compétences'),
        ('319', 'changeEquipment', 'Équipement'),
        ('320', 'changeActorText', 'Nom d’acteur'),
        ('321', 'changeClass', 'Classe d’acteur'),
        ('322', 'changeActorImages', 'Graphismes d’acteur'),
        ('323', 'systemFlag', 'Graphismes de véhicule'),
        ('324', 'changeActorText', 'Surnom d’acteur'),
        ('331', 'changeEnemyHp', 'PV ennemi'),
        ('332', 'changeEnemyMp', 'PM ennemi'),
        ('333', 'changeEnemyState', 'État ennemi'),
        ('334', 'enemyRecoverAll', 'Guérison totale ennemi'),
        ('335', 'enemyAppear', 'Apparition d’ennemi'),
        ('336', 'enemyTransform', 'Transformation d’ennemi'),
        ('337', 'enemyAnimation', 'Animation sur ennemi'),
        ('339', 'forceAction', 'Action forcée'),
        ('340', 'abortBattle', 'Interruption de combat'),
        ('351', 'menu', 'Ouverture du menu'),
        ('352', 'menu', 'Ouverture de l’écran de sauvegarde'),
        ('353', 'gameOver', 'Game Over'),
        ('354', 'returnToTitle', 'Retour à l’écran titre'),
        ('355', 'script', 'Script Ruby'),
    ]),

    # MV and MZ Commands
    ('mv', [
        ('118', 'goto', 'Étiquette vers story passage / goto'),
        ('119', 'goto', 'Saut d’étiquette vers goto'),
        ('124', 'timer', 'Minuteur MV vers commande timer'),
        ('132', 'systemFlag', 'BGM de combat vers systemFlag'),
        ('133', 'systemFlag', 'ME de victoire vers systemFlag'),
        ('134', 'systemFlag', 'Accès sauvegarde vers systemFlag'),
        ('135', 'systemFlag', 'Accès menu vers systemFlag'),
        ('136', 'systemFlag', 'Accès rencontres vers systemFlag'),
        ('137', 'systemFlag', 'Accès formation vers systemFlag'),
        ('138', 'systemFlag', 'Couleur de fenêtre'),
        ('139', 'systemFlag', 'ME de défaite vers systemFlag'),
        ('140', 'systemFlag', 'BGM de véhicule'),
        ('202', 'vehicleLocation', 'Position de véhicule'),
        ('206', 'vehicleBoard', 'Montée/descente de véhicule'),
        ('211', 'setTransparent', 'Transparence héros'),
        ('216', 'systemFlag', 'Suiveurs vers systemFlag'),
        ('217', 'gatherFollowers', 'Rassemblement des suiveurs'),
        ('233', 'rotatePicture', 'Rotation d’image'),
        ('261', 'playMovie', 'Lecture de vidéo'),
        ('281', 'systemFlag', 'Bandeau de nom de carte'),
        ('282', 'changeTileset', 'Changement de tileset'),
        ('283', 'systemFlag', 'Arrière-plan de combat de carte'),
        ('284', 'changeParallax', 'Changement de parallaxe'),
        ('285', 'locationInfo', 'Informations de position / terrain tag'),
        ('303', 'inputName', 'Saisie de nom vers inputName'),
        ('320', 'changeActorText', 'Nom d’acteur'),
        ('321', 'changeClass', 'Classe d’acteur'),
        ('322', 'changeActorImages', 'Graphismes d’acteur'),
        ('323', 'systemFlag', 'Graphismes de véhicule'),
        ('324', 'changeActorText', 'Surnom d’acteur'),
        ('325', 'changeProfile', 'Profil d’acteur'),
        ('334', 'enemyRecoverAll', 'Guérison totale ennemi'),
        ('335', 'enemyAppear', 'Apparition d’ennemi'),
        ('336', 'enemyTransform', 'Transformation d’ennemi'),
        ('337', 'enemyAnimation', 'Animation sur ennemi'),
        ('339', 'forceAction', 'Action forcée'),
        ('340', 'abortBattle', 'Interruption de combat'),
        ('351', 'menu', 'Ouverture du menu'),
        ('352', 'menu', 'Ouverture de la sauvegarde'),
        ('353', 'gameOver', 'Game Over'),
        ('354', 'returnToTitle', 'Retour à l’écran titre'),
        ('356', 'pluginCommand', 'Commande de plugin MV'),
    ]),
    ('mz', [
        ('118', 'goto', 'Étiquette vers story passage / goto'),
        ('119', 'goto', 'Saut d’étiquette vers goto'),
        ('124', 'timer', 'Minuteur MZ vers commande timer'),
        ('132', 'systemFlag', 'BGM de combat vers systemFlag'),
        ('133', 'systemFlag', 'ME de victoire vers systemFlag'),
        ('134', 'systemFlag', 'Accès sauvegarde vers systemFlag'),
        ('135', 'systemFlag', 'Accès menu vers systemFlag'),
        ('136', 'systemFlag', 'Accès rencontres vers systemFlag'),
        ('137', 'systemFlag', 'Accès formation vers systemFlag'),
        ('138', 'systemFlag', 'Couleur de fenêtre'),
        ('139', 'systemFlag', 'ME de défaite vers systemFlag'),
        ('140', 'systemFlag', 'BGM de véhicule'),
        ('202', 'vehicleLocation', 'Position de véhicule'),
        ('206', 'vehicleBoard', 'Montée/descente de véhicule'),
        ('211', 'setTransparent', 'Transparence héros'),
        ('216', 'systemFlag', 'Suiveurs vers systemFlag'),
        ('217', 'gatherFollowers', 'Rassemblement des suiveurs'),
        ('233', 'rotatePicture', 'Rotation d’image'),
        ('261', 'playMovie', 'Lecture de vidéo'),
        ('281', 'systemFlag', 'Bandeau de nom de carte'),
        ('282', 'changeTileset', 'Changement de tileset'),
        ('283', 'systemFlag', 'Arrière-plan de combat de carte'),
        ('284', 'changeParallax', 'Changement de parallaxe'),
        ('285', 'locationInfo', 'Informations de position / terrain tag'),
        ('303', 'inputName', 'Saisie de nom vers inputName'),
        ('320', 'changeActorText', 'Nom d’acteur'),
        ('321', 'changeClass', 'Classe d’acteur'),
        ('322', 'changeActorImages', 'Graphismes d’acteur'),
        ('323', 'systemFlag', 'Graphismes de véhicule'),
        ('324', 'changeActorText', 'Surnom d’acteur'),
        ('325', 'changeProfile', 'Profil d’acteur'),
        ('334', 'enemyRecoverAll', 'Guérison totale ennemi'),
        ('335', 'enemyAppear', 'Apparition d’ennemi'),
        ('336', 'enemyTransform', 'Transformation d’ennemi'),
        ('337', 'enemyAnimation', 'Animation sur ennemi'),
        ('339', 'forceAction', 'Action forcée'),
        ('340', 'abortBattle', 'Interruption de combat'),
        ('351', 'menu', 'Ouverture du menu'),
        ('352', 'menu', 'Ouverture de la sauvegarde'),
        ('353', 'gameOver', 'Game Over'),
        ('354', 'returnToTitle', 'Retour à l’écran titre'),
        ('357', 'pluginCommand', 'Commande de plugin MZ'),
    ]),
]

for eng, rules in mappings_rules:
    source_id = src_mv if eng in ('mv', 'mz') else src_lcf if eng in ('2000', '2003') else src_rgss
    for code, mwgp_cmd, det in rules:
        if mwgp_cmd not in mwgp_item_map:
            continue
        mwgp_id = mwgp_item_map[mwgp_cmd]
        item_row = db.execute("SELECT id FROM items WHERE engine_id=? AND kind='event_command' AND code=?", (eng, code)).fetchone()
        if item_row:
            item_id = item_row[0]
            cur = db.execute("SELECT 1 FROM command_mappings WHERE item_id=? AND mwgp_item_id=?", (item_id, mwgp_id)).fetchone()
            if cur is None:
                db.execute("INSERT INTO command_mappings(item_id, mwgp_item_id, detail, source_id) VALUES (?, ?, ?, ?)",
                           (item_id, mwgp_id, det, source_id))
                mappings_added += 1

# Also map move commands 1..45 to their MWGP vocabulary counterparts
move_mapping_specs = [
    (range(1, 14), 'move', 'Étape de déplacement sur la grille vers move'),
    ([14], 'move', 'Étape de saut vers move { jump }'),
    ([15], 'wait', 'Attente d’itinéraire vers wait'),
    (range(16, 27), 'turn', 'Orientation vers commande turn'),
    ([27, 28], 'setSwitch', 'Interrupteur en cours de route vers setSwitch'),
    (range(29, 37), 'routeOption', 'Option d’allure ou animation vers routeOption'),
    ([37, 38], 'routeThrough', 'Mode traversable vers routeThrough'),
    ([39, 40], 'setTransparent', 'Transparence vers setTransparent'),
    ([41], 'routeImage', 'Changement d’image vers routeImage'),
    ([42], 'setTransparent', 'Opacité vers setTransparent'),
    ([44], 'sound', 'Effet sonore vers sound'),
    ([45], 'script', 'Script de route vers script'),
]

for eng in ('mv', 'mz', 'xp', 'vx', 'ace'):
    source_id = src_mv if eng in ('mv', 'mz') else src_rgss
    for codes, mwgp_cmd, det in move_mapping_specs:
        if mwgp_cmd not in mwgp_item_map:
            continue
        mwgp_id = mwgp_item_map[mwgp_cmd]
        for c in codes:
            row = db.execute("SELECT id FROM items WHERE engine_id=? AND kind='move_command' AND code=?", (eng, str(c))).fetchone()
            if row:
                item_id = row[0]
                cur = db.execute("SELECT 1 FROM command_mappings WHERE item_id=? AND mwgp_item_id=?", (item_id, mwgp_id)).fetchone()
                if cur is None:
                    db.execute("INSERT INTO command_mappings(item_id, mwgp_item_id, detail, source_id) VALUES (?, ?, ?, ?)",
                               (item_id, mwgp_id, det, source_id))
                    mappings_added += 1

db.commit()

print(f"Items added: {items_added}")
print(f"Assessments updated/inserted: {assessments_updated}")
print(f"History entries recorded: {history_count}")
print(f"Command mappings added: {mappings_added}")
print("Integrity check:", db.execute("PRAGMA integrity_check").fetchone()[0])
db.close()
