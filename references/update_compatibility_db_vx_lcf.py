"""Revision du 1er novembre 2026 : commandes VX/Ace d'acteur, d'ennemi et de système, XP 233/236,
auberge et bras de boutique LCF, cibles de téléportation/fuite LCF.

Reproductible sur l'instantané courant ; ne touche que les lignes listées ci-dessous et garde
l'ancienne évaluation dans assessment_history. Relancer ne change rien (idempotent).
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dbtools import RatingDb

rdb = RatingDb(sys.argv[1] if len(sys.argv) > 1 else None)
db, today = rdb.db, rdb.today
source = rdb.source
ANY = ('supported', 'partial', 'unsupported', 'unknown', 'not_applicable')   # revise a rating that exists, never create one


def update(engine, code, component, status, detail, source_id, reason):
    """Rate an event command of `engine`; commands the inventory lacks are skipped."""
    item_id = rdb.item(engine, 'event_command', code)
    if item_id is not None:
        rdb.rate(item_id, component, status, detail, source_id, reason)


src = {
    'rgss': source('tools/convert-rgss.js', 'Convertisseur RGSS : traitement des commandes'),
    'vx': source('tools/rgss-vx.mjs', 'Table et classification VX'),
    'lcf': source('tools/convert-lcf.mjs', 'Convertisseur LCF : traitement réel des commandes et mouvements'),
    'player': source('src/player/player-core.js', 'Player MWGP : exécution des commandes'),
    'tests': source('tools/test-smoke.mjs', 'Conversion synthétique XP/VX/Ace et validation de manifestes'),
}
# ---- VX / Ace -------------------------------------------------------------------------------
VXACE_SUPPORTED = [124, 132, 133, 134, 135, 136, 206, 211, 233] + list(range(311, 324)) + list(range(331, 338)) + [340, 351, 352, 353, 354]
reason = 'Conversion VX/Ace des commandes d’acteur, d’ennemi et de système (mises en forme de MV, lues dans Game_Interpreter)'
for engine in ('vx', 'ace'):
    layout = ('Ace : [portée, acteur, ...] comme MV' if engine == 'ace' else 'VX : un identifiant d’acteur (0 = toute l’équipe)')
    for code in VXACE_SUPPORTED:
        update(engine, code, 'converter', 'supported',
               f'Converti par convert-rgss.js vers le vocabulaire MWGP commun avec MV ({layout}), disposition lue dans le Game_Interpreter livré. '
               'Aucun projet VX/Ace local pour confirmer sur données réelles.', src['rgss'], reason)
        update(engine, code, 'player', 'partial',
               'Le player exécute la commande MWGP correspondante (même chemin que MV/MZ) ; non éprouvée sur un jeu VX/Ace.', src['player'], reason)
        update(engine, code, 'pipeline', 'partial',
               'Conversion et player existent ; vérification sur un jeu VX/Ace réel manquante.', src['tests'], reason)
    update(engine, 339, 'converter', 'partial',
           'Les actions de compétence sont converties ; une action de base VX (attaque, garde, fuite, attente) reste un marqueur unsupported.',
           src['rgss'], reason)
    update(engine, 339, 'player', 'partial', 'Le player exécute forceAction dans un événement de troupe (chemin MV).', src['player'], reason)
    update(engine, 339, 'pipeline', 'partial', 'Partiel : actions de base VX non converties.', src['tests'], reason)

# ---- XP -------------------------------------------------------------------------------------
reason = 'XP : rotatePicture et weather existent dans le vocabulaire MWGP'
for code, what in ((233, 'Rotate Picture → rotatePicture'), (236, 'Set Weather Effects → weather (40 images/s)')):
    update('xp', code, 'converter', 'supported', f'Converti par convert-rgss.js : {what}.', src['rgss'], reason)
    update('xp', code, 'player', 'partial', 'Exécuté par le player via la commande MWGP correspondante ; non éprouvé sur un jeu XP.', src['player'], reason)
    update('xp', code, 'pipeline', 'partial', 'Conversion et player existent ; vérification sur un jeu XP réel manquante.', src['tests'], reason)

reason = 'XP 205 : teinte du brouillard'
update('xp', 205, 'converter', 'supported', 'Converti en mapSettings {kind: fogTone, tone, duration}.', src['rgss'], reason)
update('xp', 205, 'player', 'partial', 'La couche de brouillard est teintée (applyFogTone) : seule la part assombrissante du ton est reproduite ; ni le gris ni la durée.', src['player'], reason)
update('xp', 205, 'pipeline', 'partial', 'Approximation par teinte multiplicative.', src['tests'], reason)

reason = 'XP : mode de fusion des images'
fid = db.execute("SELECT id FROM items WHERE engine_id='xp' AND kind='feature' AND code='rt:picture-blend-mode'").fetchone()
if fid:
    for comp, detail, sid in (('converter', 'Show/Move Picture XP : le mode additif est repris (blendMode 1) ; le mode soustractif n’a pas d’équivalent et reste normal.', src['rgss']),
                              ('player', 'sprite.blendMode posé comme pour MV (additif) ; effet visuel non contrôlé en jeu.', src['player']),
                              ('pipeline', 'Additif seulement ; soustractif non reproduit.', src['tests'])):
        rdb.rate(fid[0], comp, 'partial', detail, sid, reason, only_from=ANY)

# ---- LCF (2000 / 2003) ------------------------------------------------------------------------
reason = 'LCF : auberge, bras de boutique/auberge, cibles de téléportation et de fuite'
for engine in ('2000', '2003'):
    update(engine, 10730, 'converter', 'partial',
           'Converti en inn {price, stay, noStay} ; le texte de la base (messages de l’auberge) n’est pas repris.', src['lcf'], reason)
    update(engine, 10730, 'player', 'partial',
           'openInn : propose de rester (si l’or suffit), paie, soigne toute l’équipe et exécute le bras Stay ou NoStay ; sans messages de la base ni fondu.', src['player'], reason)
    update(engine, 10730, 'pipeline', 'partial', 'Chemin complet existant ; messages de la base absents.', src['lcf'], reason)
    for code in (20720, 20721, 20722, 20730, 20731, 20732):
        what = 'boutique' if code < 20730 else 'auberge'
        update(engine, code, 'converter', 'supported', f'Bras ou fin de bloc de la commande {what} : absorbé par la conversion (collectBlock).', src['lcf'], reason)
        update(engine, code, 'player', 'not_applicable', 'Marqueur structurel absorbé à la conversion.', src['lcf'], reason)
        update(engine, code, 'pipeline', 'supported', 'Les bras s’exécutent selon qu’un achat/vente ou un séjour a eu lieu.', src['player'], reason)
    for code, what in ((11810, 'cible de téléportation'), (11830, 'cible de fuite')):
        update(engine, code, 'converter', 'partial', f'Converti en systemFlag ({what}) : stocké dans l’état système, aucun sort ne la consomme.', src['lcf'], reason)
        update(engine, code, 'player', 'partial', 'Stocké dans rpgExtra.system.', src['player'], reason)
        update(engine, code, 'pipeline', 'partial', 'Stockage seul.', src['lcf'], reason)
    for code in (5004, 5005):
        update(engine, code, 'converter', 'supported', 'Sans effet dans un navigateur : la commande est volontairement ignorée.', src['lcf'], reason)
        update(engine, code, 'player', 'not_applicable', 'Fenêtre et options vidéo appartiennent au navigateur.', src['lcf'], reason)
        update(engine, code, 'pipeline', 'supported', 'Sans objet dans un navigateur.', src['lcf'], reason)

reason = 'LCF 10500 : attaque simulée'
for engine in ('2000', '2003'):
    update(engine, 10500, 'converter', 'supported', 'Converti en simulatedAttack {scope, actor, atk, def, spi, variance, variable} (disposition lue dans EasyRPG).', src['lcf'], reason)
    update(engine, 10500, 'player', 'partial', 'simulatedAttack : atk - déf*DEF/400 - esp*ESP/800, variance, PV retirés, résultat stocké ; paramètres de base de l’acteur (sans équipement), formule de variance approchée.', src['player'], reason)
    update(engine, 10500, 'pipeline', 'partial', 'Chemin complet ; équipement et variance exacte absents.', src['tests'], reason)

reason = 'LCF 1006 : fuite forcée'
for engine in ('2000', '2003'):
    update(engine, 1006, 'converter', 'partial', 'Converti : équipe → abortBattle, ennemis → enemyFlee ; le contrôle des conditions pincer/encerclement (p[2]) est ignoré.', src['lcf'], reason)
    update(engine, 1006, 'player', 'partial', 'enemyFlee marque les ennemis comme partis (escaped) ; abortBattle pour l’équipe ; pas de son ni d’animation de fuite.', src['player'], reason)
    update(engine, 1006, 'pipeline', 'partial', 'Chemin complet ; conditions de bataille non contrôlées.', src['tests'], reason)

reason = 'Zoom d’écran : Game_Screen du jeu piloté par le player'
for engine in ('mv', 'mz'):
    fid = db.execute("SELECT id FROM items WHERE engine_id=? AND kind='feature' AND code='rt:screen-zoom'", (engine,)).fetchone()
    if not fid:
        continue
    for comp, detail, sid in (
        ('player', 'Le player fait avancer le Game_Screen du moteur du jeu (rgss.screenZoom) et applique l’échelle à la caméra en gardant fixe le point de zoom ; images, fenêtres et effets restent fixes. Vérifié dans Chromium sur un jeu MV avec moteur : taille du sprite du héros 60 px -> 120 px à l’échelle 2. Non vérifié : jeux sans bibliothèque de plugins (pas de moteur chargé), centre de zoom hors écran, sauvegarde/chargement pendant un zoom.', src['player']),
        ('pipeline', 'Chemin complet pour les jeux qui embarquent le moteur ; pas de commande d’événement de zoom dans MV/MZ, le zoom vient d’un script ou d’un plugin.', src['player'])):
        rdb.rate(fid[0], comp, 'partial', detail, sid, reason, only_from=ANY)

reason = 'Cartes bouclées MV/MZ'
for engine in ('mv', 'mz'):
    fid = db.execute("SELECT id FROM items WHERE engine_id=? AND kind='feature' AND code='rt:map-loop'", (engine,)).fetchone()
    if not fid:
        continue
    for comp, status, detail, sid in (
        ('converter', 'supported', 'Le type de défilement de la carte (scrollType) est conservé dans les données brutes de la carte.', src['rgss']),
        ('player', 'partial', 'Le player boucle les déplacements du joueur (cellule d’arrivée ramenée dans la carte), supprime les bornes de la caméra sur l’axe bouclé et redessine la carte un cran plus loin de chaque côté. Vérifié dans Chromium (carte 16 de Elementals, 25 de large) : de x=1 le joueur passe à x=24 et le raccord est continu. Non géré : événements, suiveurs et véhicules ne sont pas dessinés de l’autre côté du raccord ; les routes au clic ne traversent pas le bord ; les événements autonomes restent dans la carte.', src['player']),
        ('pipeline', 'partial', 'Chemin complet pour le joueur ; personnages non bouclés.', src['player'])):
        rdb.rate(fid[0], comp, status, detail, sid, reason, only_from=ANY)

reason = 'Maniac 3013 : tableaux de variables'
for engine in ('2000', '2003'):
    update(engine, 3013, 'converter', 'partial', 'Converti d’après EasyRPG (CommandManiacControlVarArray) en suites de modifyVariable pour les formes directes (copie, ajout, soustraction, multiplication, division, modulo) ; tri, mélange, échange, énumération, opérations binaires et modes indirects restent des marqueurs unsupported. Écrit d’après la source EasyRPG, sans fixture LCF ni jeu pour l’essayer.', src['lcf'], reason)
    update(engine, 3013, 'player', 'partial', 'Exécuté par modifyVariable, déjà couvert pour les autres moteurs.', src['player'], reason)
    update(engine, 3013, 'pipeline', 'partial', 'Chemin complet pour les formes directes ; non essayé sur un jeu Maniac.', src['lcf'], reason)

reason = 'LCF : routes BER, minuterie à trois opérations, interrupteur indirect (vérifiés sur deux projets réels)'
for engine in ('2000', '2003'):
    update(engine, 11330, 'converter', 'partial', 'Les entiers de la route (id d’interrupteur, volume, tonalité, longueur de chaîne) sont des entiers BER répartis sur plusieurs paramètres (DecodeInt d’EasyRPG) : lus ainsi, la route ne se désynchronise plus. Sur les deux projets 2000/2003 locaux, les marqueurs unsupported de 11330 passent de 58 (Shadow’s Penance) et 19 (Theia) à 0. Les codes de route inconnus restent des marqueurs.', src['lcf'], reason)
    update(engine, 10230, 'converter', 'partial', 'Trois opérations comme EasyRPG (CommandTimerOperation) : régler le temps (direct ou variable) sans démarrer, démarrer, arrêter ; arrêter la seconde minuterie est sans effet (le player n’en a qu’une), toute autre utilisation de la seconde reste un marqueur. L’ancienne conversion prenait « régler » pour « démarrer ». Theia : 41 marqueurs -> 1.', src['lcf'], reason)
    update(engine, 10230, 'player', 'partial', 'setTimer gère set/setVariable (temps réglé sans démarrage), resume et stop ; non essayé en jeu.', src['player'], reason)
    update(engine, 10210, 'converter', 'partial', 'La cible peut être lue dans une variable (setSwitchIndirect : activer, désactiver, inverser) ; les plages, le basculement et l’inversion existaient déjà. Theia : 96 marqueurs -> 0.', src['lcf'], reason)
    update(engine, 10210, 'player', 'partial', 'setSwitchIndirect lit l’identifiant dans la variable à l’exécution ; un identifiant non positif est ignoré avec un avertissement. Non essayé en jeu.', src['player'], reason)

reason = 'LCF 11750 : substitution de tuiles'
for engine in ('2000', '2003'):
    update(engine, 11750, 'converter', 'supported', 'Converti en substituteTile {layer, from, to} (les puces 5000+n du bas et 10000+n du haut passent par chipsetFrameFor, comme les cartes). Theia : le marqueur unsupported disparaît.', src['lcf'], reason)
    update(engine, 11750, 'player', 'partial', 'substituteTile remplace les cellules de la couche dans les données de la carte (passage selon la nouvelle tuile) et redessine par setTile. Vérifié dans Chromium sur Theia, carte 524 : 6 cellules passent de l’ancienne à la nouvelle tuile, sans erreur de page. Non vérifié à l’œil ; la substitution n’est pas enregistrée dans les sauvegardes (EasyRPG la mémorise par carte).', src['player'], reason)
    update(engine, 11750, 'pipeline', 'partial', 'Chemin complet ; rendu non contrôlé visuellement et pas de persistance en sauvegarde.', src['lcf'], reason)

reason = 'Maniac 3004 / 3005'
for engine in ('2000', '2003'):
    update(engine, 3004, 'converter', 'supported', 'Sans effet : CommandManiacEndLoadProcess est un no-op dans l’interpréteur EasyRPG ; la commande est ignorée.', src['lcf'], reason)
    update(engine, 3004, 'player', 'not_applicable', 'Rien à exécuter.', src['lcf'], reason)
    update(engine, 3004, 'pipeline', 'supported', 'No-op, comme dans EasyRPG.', src['lcf'], reason)
    update(engine, 3005, 'converter', 'supported', 'Converti en mousePosition {xVar, yVar} (disposition lue dans EasyRPG).', src['lcf'], reason)
    update(engine, 3005, 'player', 'partial', 'Le player garde la dernière position du pointeur sur le canvas (pointermove) et la range dans les deux variables, en pixels du jeu. Vérifié dans Chromium : pointeur à 25 % / 50 % d’un écran 816x624 -> (204, 312). Non géré : toucher sans pointeur, position hors du canvas (reste la dernière), commande jamais lue avant un premier mouvement (0, 0).', src['player'], reason)
    update(engine, 3005, 'pipeline', 'partial', 'Chemin complet ; essayé sur la page, pas sur un jeu Maniac.', src['lcf'], reason)

reason = 'Maniac 3002 / 3003 : sauvegarde et chargement par fichier'
for engine in ('2000', '2003'):
    update(engine, 3002, 'converter', 'supported', 'Converti en saveSlot {slot | slotVar, resultVar} (disposition lue dans EasyRPG).', src['lcf'], reason)
    update(engine, 3002, 'player', 'partial', 'saveSlot écrit le fichier 1..5 du player et range 1 ou 0 dans la variable de résultat ; un fichier hors de 1..5 est refusé (EasyRPG en admet davantage). Vérifié dans Chromium sur Theia : fichier 2 -> résultat 1, fichier 9 -> résultat 0.', src['player'], reason)
    update(engine, 3002, 'pipeline', 'partial', 'Chemin complet ; fichiers limités à 5, essayé sur la page et pas sur un jeu Maniac.', src['lcf'], reason)
    update(engine, 3003, 'converter', 'supported', 'Converti en loadSlot {slot | slotVar}.', src['lcf'], reason)
    update(engine, 3003, 'player', 'partial', 'loadSlot charge le fichier 1..5 s’il existe, sinon ne fait rien ; pas de fondu au noir (EasyRPG non plus). Vérifié dans Chromium sur Theia : la position du joueur est restituée, sans erreur de page.', src['player'], reason)
    update(engine, 3003, 'pipeline', 'partial', 'Chemin complet ; essayé sur la page, pas sur un jeu Maniac.', src['lcf'], reason)

reason = 'LCF : images BMP/XYZ converties en PNG, visages 48 px, atlas du chipset'
for engine in ('2000', '2003'):
    fid = db.execute("SELECT id FROM items WHERE engine_id=? AND kind='feature' AND code='assets'", (engine,)).fetchone()
    if not fid:
        continue
    detail = ('Les images BMP et XYZ du projet (tools/rm2k-image.mjs) deviennent des PNG dont l’entrée 0 de la palette est transparente '
              '(panoramas et titres restent opaques) ; un PNG du même nom est prioritaire. Avant, elles étaient copiées telles quelles alors que le player demande des .png : '
              'sur Shadow’s Penance 97 images (dont 4 chipsets et 4 planches de personnages) manquaient, les 404 passent de 80 à 1 (fichier absent du jeu lui-même). '
              'Les 97 BMP des deux projets locaux se décodent (test-rm2k-image) ; XYZ n’est vérifié que sur un fichier synthétique ; la transparence des images est supposée comme pour les autres palettes (EasyRPG). '
              'Les planches du RTP que le jeu ne livre pas restent absentes (sprite de remplacement).')
    rdb.rate(fid[0], 'converter', None, detail, src['lcf'], reason, only_from=ANY)
    fid = db.execute("SELECT id FROM items WHERE engine_id=? AND kind='feature' AND code='messages'", (engine,)).fetchone()
    if fid:
        detail = 'Les visages 2000/2003 sont découpés en cases de 48 px (et non 144 px comme MV/MZ) ; le portrait s’affiche dans les dialogues (vérifié sur Theia, FERION). Avant, une planche de visages donnait 0 image ou un mauvais découpage et une erreur de page.'
        rdb.rate(fid[0], 'player', None, detail, src['player'], reason, only_from=ANY)

reason = 'Décision : les commandes sans équivalent navigateur sont not_applicable ; 3017 converti d’après EasyRPG'
NOT_BROWSER = {
    3006: 'Maniac Set Mouse Position : un navigateur ne peut pas déplacer le pointeur de l’utilisateur (EasyRPG ne la prend pas en charge non plus).',
    3016: 'Maniac Control Global Save : fichier de sauvegarde global partagé entre parties, propre à l’hôte Maniac ; le navigateur n’a pas de fichier hôte.',
    2055: 'EasyRPG Process JSON : traitement de données JSON de l’hôte EasyRPG sur des fichiers et des chaînes ; aucun équivalent dans un navigateur sans fichiers hôte.',
}
for engine in ('2000', '2003'):
    for code, why in NOT_BROWSER.items():
        update(engine, code, 'converter', 'not_applicable', why + ' La conversion laisse un marqueur unsupported visible dans la console.', src['lcf'], reason)
        update(engine, code, 'player', 'not_applicable', why, src['lcf'], reason)
        update(engine, code, 'pipeline', 'not_applicable', why, src['lcf'], reason)
    update(engine, 3017, 'converter', 'partial', 'Converti en changePictureId {op, from, size, arg} (déplacer, échanger, glisser) pour les opérandes constants, d’après CommandManiacChangePictureId d’EasyRPG ; les opérandes variables ou indirects restent des marqueurs unsupported. Non essayé sur un jeu Maniac.', src['lcf'], reason)
    update(engine, 3017, 'player', 'partial', 'changePictureId re-numérote les images affichées (et leurs transitions) dans le sens d’EasyRPG ; vérifié sur la page avec des images simulées (échange, déplacement sur un numéro occupé, glissement). Ordre d’empilement non recalculé.', src['player'], reason)
    update(engine, 3017, 'pipeline', 'partial', 'Chemin complet pour les opérandes constants ; non essayé sur un jeu Maniac.', src['lcf'], reason)

reason = 'Maniac 3008 : informations sur une image'
for engine in ('2000', '2003'):
    update(engine, 3008, 'converter', 'partial', 'Converti en getPictureInfo {picture | pictureVar, info, origin, vars} d’après CommandManiacGetPictureInfo d’EasyRPG pour la position, la taille et la cible d’un déplacement ; la lecture de pixels (type 3) et les modes d’adressage des autres opérandes restent des marqueurs unsupported. Non essayé sur un jeu Maniac.', src['lcf'], reason)
    update(engine, 3008, 'player', 'partial', 'getPictureInfo range x, y, largeur, hauteur dans quatre variables (zéros si l’image n’existe pas) ; formules vérifiées sur la page avec une image simulée (position, taille à l’échelle, coin haut-gauche, bords, cible du déplacement). Pas d’essai avec une vraie image.', src['player'], reason)
    update(engine, 3008, 'pipeline', 'partial', 'Chemin complet pour les types 0 à 2 ; pixels non lus.', src['lcf'], reason)

reason = 'Maniac 3021 : informations sur le jeu (taille de carte, tileset)'
for engine in ('2000', '2003'):
    update(engine, 3021, 'converter', 'partial', 'Converti en getGameInfo pour la taille de la carte et le numéro de tileset ; les autres sous-types (tuiles, taille de fenêtre, pixels de l’écran, état de l’interpréteur, visage et sprite avec variables texte) restent des marqueurs unsupported. Écrit d’après CommandManiacGetGameInfo d’EasyRPG, non essayé sur un jeu Maniac.', src['lcf'], reason)
    update(engine, 3021, 'player', 'partial', 'getGameInfo range la largeur et la hauteur de la carte (variable et suivante) et son tileset ; vérifié sur la page (Theia, carte 524 : 40, 37, tileset 66).', src['player'], reason)
    update(engine, 3021, 'pipeline', 'partial', 'Chemin complet pour deux sous-types sur neuf environ.', src['lcf'], reason)

reason = 'Maniac 3019 : appel de commande'
for engine in ('2000', '2003'):
    update(engine, 3019, 'converter', 'partial', 'Le mode « valeurs en ligne » avec constantes (code, paramètres et chaîne donnés dans la commande) est converti en la commande ordinaire correspondante par le convertisseur lui-même (vérifié sur des commandes synthétiques : attente, interrupteur, message) ; les modes variable, expression, les opérandes indirects, les commandes qui ouvrent ou ferment un bloc et l’appel récursif restent des marqueurs unsupported. D’après ResolveEventCommand d’EasyRPG, non essayé sur un jeu Maniac.', src['lcf'], reason)
    update(engine, 3019, 'player', 'partial', 'Rien de propre au player : la commande résultante passe par son chemin habituel.', src['player'], reason)
    update(engine, 3019, 'pipeline', 'partial', 'Chemin complet pour le mode en ligne constant.', src['lcf'], reason)

reason = 'EasyRPG 2002 : déclencher un événement'
for engine in ('2000', '2003'):
    update(engine, 2002, 'converter', 'partial', 'Converti en triggerEventAt {x | xVar, y | yVar} d’après CommandEasyRpgTriggerEventAt ; le drapeau « l’événement se tourne vers le joueur » est ignoré (le player le fait déjà pour une page Action). Non essayé sur un jeu EasyRPG.', src['lcf'], reason)
    update(engine, 2002, 'player', 'partial', 'triggerEventAt lance la page Action de l’événement sur la cellule ; vérifié dans Chromium sur Theia (carte 1) : cellule vide sans effet, cellule (6, 4) avec la ligne en variable -> dialogue de l’événement 1.', src['player'], reason)
    update(engine, 2002, 'pipeline', 'partial', 'Chemin complet ; essayé sur la page, pas sur un jeu EasyRPG.', src['lcf'], reason)

reason = 'EasyRPG 2051 : attendre la fin d’un déplacement'
for engine in ('2000', '2003'):
    update(engine, 2051, 'converter', 'partial', 'Converti en waitForMovement {target | targetVar, resultVar} d’après CommandEasyRpgWaitForSingleMovement ; la limite d’échecs (annuler un trajet qui bute) est ignorée. Non essayé sur un jeu EasyRPG.', src['lcf'], reason)
    update(engine, 2051, 'player', 'partial', 'waitForMovement attend qu’aucun trajet ne tourne pour le personnage puis écrit 1 dans la variable de résultat (jamais 0 : pas de compte d’échecs). Vérifié dans Chromium sur Theia : sans trajet, retour immédiat ; avec un trajet de 2 pas, attente d’environ 300 ms et position (20, 0) -> (22, 0).', src['player'], reason)
    update(engine, 2051, 'pipeline', 'partial', 'Chemin complet sans la limite d’échecs.', src['lcf'], reason)

reason = 'EasyRPG : commande 2058 non documentée'
why_none = 'Aucune définition de comportement trouvée dans le dépôt EasyRPG local, la branche principale en ligne ou les références Maniacs consultées ; le code n’apparaît que dans la liste liblcf. La conversion conserve un marqueur unsupported visible.'
for engine in ('2000', '2003'):
    for component in ('converter', 'player', 'pipeline'):
        update(engine, 2058, component, 'not_applicable', why_none + ' Décision de l’utilisateur (2026-11-01) : aucun comportement défini nulle part, donc not_applicable.', src['lcf'] if component != 'player' else src['player'], 'Décision : commande dont aucun logiciel de référence ne définit le comportement')

reason = 'Maniacs 3028 et 3029 : documentation et exécution partielle'
for engine in ('2000', '2003'):
    update(engine, 3028, 'converter', 'partial', 'Convertit les paramètres constants vers drawTilePicture. Le mode opérandes variables, les chipsets alternatifs et les motifs animés ne sont pas entièrement gérés.', src['lcf'], reason)
    update(engine, 3028, 'player', 'partial', 'Dessine les puces du chipset courant dans une image existante en RPG Maker 2003 ; RPG Maker 2000, les chipsets alternatifs et les motifs animés ne sont pas encore gérés.', src['player'], reason)
    update(engine, 3028, 'pipeline', 'partial', 'Chemin complet limité aux paramètres constants et au chipset courant dans RPG Maker 2003.', src['lcf'], reason)
    update(engine, 3029, 'converter', 'partial', 'Convertit le reset, les quatre flags et la configuration à sept paramètres observée dans CSA. Le transfert détaillé des arguments reste à vérifier.', src['lcf'], reason)
    update(engine, 3029, 'player', 'partial', 'Exécute le common event configuré pour \\E, l’ouverture/fermeture d’une boîte de dialogue et chaque caractère révélé. Les plages de variables et chaînes system/user ne reçoivent pas encore les arguments de l’événement.', src['player'], reason)
    update(engine, 3029, 'pipeline', 'partial', 'Chemin complet pour les flags et hooks de dialogue ; données passées aux plages system/user encore absentes.', src['lcf'], reason)

db.execute("UPDATE metadata SET value=? WHERE key='last_reviewed'", (today,))
db.commit()
print('assessment rows changed:', rdb.changes)
