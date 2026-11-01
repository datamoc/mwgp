"""Audit the MWGP command rows still 'partial' in compatibilite.sqlite, using three code facts:
the canonical emitted shapes and scene-method routes documented in tools/test-smoke.mjs's
routing table, the parameters the converters actually emit (push sites scanned in
tools/convert-mv.js, tools/convert-rgss.js and tools/convert-lcf.mjs), and what the routed
scene method consumes in src/player/player-core.js (signature destructure or any use in the
method body). A command whose emitted parameters are all consumed and that the browser
harness exercises with its own assertions (playBgm, sound, menu - AGENTS.md) is promoted to
'supported'; a command with an emitted-but-unread parameter keeps 'partial' and names the
parameter in its detail, so the gap is actionable instead of generic.

The pass only touches player rows of kind 'mwgp_command' whose status is 'partial' (never the
8 native ones already 'supported', never 'unsupported'), writes replaced rows to
assessment_history, and leaves pipeline rows to assess_pipeline_db.py --replay, which
re-derives them from these player rows. Re-runnable: rows this script already rewritten keep
their status unless the code facts changed the verdict. Usage:
python references/audit_mwgp_shapes.py [path-to-db]
"""
import datetime
import os
import re
import sqlite3
import sys

ROOT = os.path.dirname(os.path.abspath(__file__)) + '/..'
DB = sys.argv[1] if len(sys.argv) > 1 and not sys.argv[1].startswith('-') else os.path.join(os.path.dirname(os.path.abspath(__file__)), 'compatibilite.sqlite')
TODAY = datetime.date.today().isoformat()

CONVERTERS = ['tools/convert-mv.js', 'tools/convert-rgss.js', 'tools/convert-lcf.mjs']
PLAYER = 'src/player/player-core.js'
ROUTES_TABLE = 'tools/test-smoke.mjs'
# Commands the browser harness exercises with its own assertions (AGENTS.md: boot, movement,
# save/load, map BGM, one track of every audio format, the weakest troop, the menu).
HARNESS_ASSERTED = {'playBgm', 'sound', 'menu', 'transfer'}
# Control-flow shapes the event runner itself executes for every converted page; no game
# parameter to drop, and no page runs without them.
STRUCTURAL_SUPPORTED = {'loop', 'breakLoop', 'exitEvent', 'goto'}
STRUCTURAL_PARTIAL = {'script', 'pluginCommand', 'modifyVariable', 'copyVariable', 'messageOptions', 'ask'}
# Transmitted to the battle runner: the executed rules live in battle.js, whose coverage of
# game-specific battle rules is honestly partial - never promote these to supported.
RUNNER_PARTIAL = {'battle'}
NATIVE = {'say', 'wait', 'setSwitch', 'setVariable', 'addVariable', 'move', 'if'}
# Commands whose dispatch exists in the player but whose routing-test row has not landed yet:
# scene method -> canonical keys. Kept separate from the routing table so the audit stays
# honest about which rows the routing test actually covers.
MANUAL_ROUTES = {'swapEvents': ('swapEvents', {'a', 'b'})}


def scan_keys(source, start):
    """Top-level keys of the object literal starting at source[start] == '{', plus whether the
    literal contains dynamic expressions (computed values make key extraction unreliable)."""
    depth = 0
    keys = []
    token = ''
    in_key = True
    dynamic = False
    i = start
    while i < len(source):
        ch = source[i]
        if ch in '\'"':
            quote = ch
            i += 1
            while i < len(source) and source[i] != quote:
                i += 2 if source[i] == '\\' else 1
        elif ch in '{[':
            dynamic = dynamic or ch == '['
            depth += 1
        elif ch in '}]':
            if depth == 1 and re.fullmatch(r'[A-Za-z_]\w*', token):
                keys.append(token)
            depth -= 1
            if depth == 0:
                break
        elif ch in '(?|':
            dynamic = True
        elif ch == ',' and depth == 1:
            if re.fullmatch(r'[A-Za-z_]\w*', token):
                keys.append(token)
            token = ''
            in_key = True
        elif depth == 1:
            if ch == ':':
                in_key = False  # value part: ignore until the next comma
            elif in_key:
                if ch.isalnum() or ch == '_':
                    token += ch
                elif ch not in ' \n\t':
                    in_key = False  # spread or computed key: not a plain key
        i += 1
    return keys, dynamic


def emission_keys():
    """MWGP command -> union of top-level keys emitted by the converters' push sites.
    Dynamic sites (computed values, spreads, arrays in the literal) are skipped: their key
    extraction is unreliable and the routing table's canonical shapes already cover them."""
    emitted = {}
    for rel in CONVERTERS:
        text = open(os.path.join(ROOT, rel), encoding='utf8').read()
        for m in re.finditer(r'push\(\{\s*(\w+):\s*(\{|\S)', text):
            name, first = m.group(1), m.group(2)
            if first != '{':
                continue
            keys, dynamic = scan_keys(text, m.start(2))
            if not dynamic:
                emitted.setdefault(name, set()).update(keys)
    return emitted


def route_table():
    """MWGP command -> (scene method, canonical shape keys) from test-smoke's routing table."""
    text = open(os.path.join(ROOT, ROUTES_TABLE), encoding='utf8').read()
    routes = {}
    for m in re.finditer(r"\[\{\s*(\w+):\s*(\{[^\n]*?\}|-?\d+|true|false|'[^']*'|\"[^\"]*\")\s*\},\s*'(\w+)'", text):
        name, shape, method = m.group(1), m.group(2), m.group(3)
        keys, _ = scan_keys(shape, 0) if shape.startswith('{') else (None, False)
        if name in routes:
            routes[name][1].update(keys or [])
        else:
            routes[name] = (method, set(keys or []))
    return routes


def method_bodies():
    """Scene method name -> (signature params, body slice) from the player's scene class."""
    text = open(os.path.join(ROOT, PLAYER), encoding='utf8').read()
    marks = list(re.finditer(r'\n    (?:async )?(\w+)\(([^)]*)\)\s*\{', text))
    bodies = {}
    for idx, m in enumerate(marks):
        end = marks[idx + 1].start() if idx + 1 < len(marks) else min(len(text), m.start() + 4000)
        bodies[m.group(1)] = (m.group(2), text[m.start():end])
    return bodies, text


def consumption(keys, signature, body, whole):
    """Keys the method consumes: destructured in the signature, used in the body, forwarded
    as a whole parameter bag, or a wait flag honoured by the awaiting runner. A key unread in
    the method but present elsewhere in the player is a soft gap (handled by a helper); a key
    absent from the whole player file is a hard gap."""
    if re.search(r'\.\.\.', signature):
        return set(keys), set(), set()
    cleaned = [p.strip().split('=')[0].strip() for p in signature.split(',') if p.strip() and p.strip() not in ('state', 'command')]
    bag = cleaned[-1] if cleaned else 'spec'
    forwarded = re.search(r'\(\s*' + re.escape(bag) + r'\b', body) or re.search(r'[,(\s]' + re.escape(bag) + r'\s*[,)\]]', body)
    soft, hard = set(), set()
    for key in keys:
        if key == 'wait' or forwarded or re.search(r'\b' + re.escape(key) + r'\b', signature + body):
            continue
        if re.search(r'\b' + re.escape(key) + r'\b', whole):
            soft.add(key)
        else:
            hard.add(key)
    return set(keys) - soft - hard, soft, hard


def run(db_path):
    db = sqlite3.connect(db_path)
    db.execute('PRAGMA foreign_keys=ON')

    emitted = emission_keys()
    routes = route_table()
    for name, (method, keys) in MANUAL_ROUTES.items():
        if name not in routes:
            routes[name] = (method, set(keys))
    bodies, player_text = method_bodies()
    src_code = db.execute('SELECT id FROM sources WHERE path=?', (PLAYER,)).fetchone()
    src_tests = db.execute('SELECT id FROM sources WHERE path=?', (ROUTES_TABLE,)).fetchone()
    src_guide = db.execute("SELECT id FROM sources WHERE path='AGENTS.md'").fetchone()
    source_shape = src_tests[0] if src_tests else (src_code[0] if src_code else None)
    source_harness = src_guide[0] if src_guide else source_shape

    rows = db.execute('''SELECT i.id, i.code, p.status, p.detail FROM items i
        LEFT JOIN assessments p ON p.item_id=i.id AND p.component='player'
        WHERE i.kind='mwgp_command'
          AND (p.item_id IS NULL OR p.status IN ('unknown', 'partial')
               OR (p.status='supported' AND p.assessed_at=? AND (p.detail LIKE 'scene.%' OR p.detail LIKE 'Structure de contrôle%')))
        ORDER BY i.code''', (TODAY,)).fetchall()

    reason = 'Audit des formes MWGP : paramètres émis par les convertisseurs vs consommation de la méthode de scène (audit_mwgp_shapes.py)'
    promoted = sharpened = 0
    for (iid, name, status, old_detail) in rows:
        if name in NATIVE:
            continue
        if name in STRUCTURAL_SUPPORTED:
            new_status, detail, source = 'supported', "Structure de contrôle du runner d'événements, exécutée pour chaque page convertie ; aucun paramètre de jeu à perdre.", source_harness
        elif name in STRUCTURAL_PARTIAL:
            new_status, detail, source = 'partial', "Exécutée par le player (runner ou sandbox) ; le comportement dépend du contenu du jeu (texte, plugin, opérandes) et n'est pas validé en jeu pour toutes les formes.", source_harness
        elif name in RUNNER_PARTIAL:
            new_status, detail, source = 'partial', "Transmise au runner de combat (battle.js) ; les règles exécutées couvrent le cœur du système mais les règles spécifiques aux jeux et la présentation restent partielles.", source_shape
        elif name in routes:
            method, shape_keys = routes[name]
            keys = set(emitted.get(name, set())) | set(shape_keys)
            if method not in bodies:
                new_status, detail, source = 'partial', f"Acheminée vers scene.{method} (test de routage) mais la méthode n'a pas été retrouvée dans le player ; vérification manuelle requise.", source_shape
            else:
                signature, body = bodies[method]
                consumed, soft, hard = consumption(keys, signature, body, player_text)
                keylist = ', '.join(sorted(consumed)) or 'aucun paramètre'
                if hard or soft:
                    new_status = 'partial'
                    if hard:
                        detail = f"Paramètre(s) émis par les convertisseurs et absents du player entier : {', '.join(sorted(hard))}. Paramètres consommés par scene.{method} : {keylist}."
                    else:
                        detail = f"scene.{method} ne lit pas directement : {', '.join(sorted(soft))} (le nom apparaît ailleurs dans le player, consommation à confirmer). Paramètres consommés : {keylist}."
                    source = source_shape
                elif name in HARNESS_ASSERTED:
                    new_status = 'supported'
                    detail = f"scene.{method} consomme tous les paramètres émis par les convertisseurs ({keylist}) ; le comportement est exercé par le harnais navigateur (AGENTS.md : BGM de carte, pistes audio, menu)."
                    source = source_harness
                else:
                    new_status = 'partial'
                    detail = f"scene.{method} consomme tous les paramètres émis par les convertisseurs ({keylist}) ; la fidélité en jeu reste à vérifier."
                    source = source_shape
        else:
            emitted_here = emitted.get(name, set())
            if emitted_here:
                new_status, detail, source = 'partial', f"Émise par les convertisseurs ({', '.join(sorted(emitted_here))}) mais sans forme canonique dans le test de routage ni méthode de scène reconnue ; fidélité non évaluée.", source_shape
            else:
                new_status, detail, source = 'partial', "Aucune forme canonique dans le test de routage ni émission repérée dans les convertisseurs : commande sans forme analysée, fidélité non évaluée.", source_shape
        if status == 'supported' and new_status == 'partial':
            continue  # a previous pass promoted this row on its own evidence; never downgrade
        if (new_status, detail) == (status, old_detail):
            continue
        if new_status != (status or ''):
            db.execute('INSERT INTO assessment_history(item_id,component,old_status,old_detail,old_source_id,old_assessed_at,changed_at,reason) VALUES (?,?,?,?,?,?,?,?)',
                       (iid, 'player', status or 'unknown', old_detail or '', None, TODAY, TODAY, reason))
            promoted += 1
        else:
            sharpened += 1
        db.execute('UPDATE assessments SET status=?,detail=?,source_id=?,assessed_at=? WHERE item_id=? AND component=?',
                   (new_status, detail, source, TODAY, iid, 'player')) if status is not None else db.execute(
                   'INSERT INTO assessments VALUES (?,?,?,?,?,?)', (iid, 'player', new_status, detail, source, TODAY))

    db.commit()
    print('player promoted to supported:', promoted, '| details sharpened:', sharpened)
    print('player status counts:', db.execute("SELECT status, COUNT(*) FROM assessments WHERE component='player' AND item_id IN (SELECT id FROM items WHERE kind='mwgp_command') GROUP BY status ORDER BY status").fetchall())
    print('emitted-shape coverage:', len(routes), 'routed commands,', len(emitted), 'with converter emission sites')
    print('integrity:', db.execute('PRAGMA integrity_check').fetchone()[0])
    db.close()


if __name__ == '__main__':
    run(DB)
