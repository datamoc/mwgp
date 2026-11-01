"""Assess the remaining 'unknown' pipeline (end-to-end) rows of compatibilite.sqlite.

The pipeline rating is the project's own global classification: it says whether a converted
game shows the behaviour at the end of the road (converter -> manifest -> player). Every
converter and player row was already assessed against the code; this pass derives each
still-'unknown' pipeline row from those component assessments instead of leaving the row
blank:

  - unsupported beats everything (a side that cannot convert or cannot run breaks the road);
  - not_applicable is transparent (the row takes the other side's rating, and a row that is
    not_applicable on both sides stays not_applicable);
  - otherwise the weaker of the two sides wins (partial beats supported);
  - a side still unknown or missing keeps the row unknown (prudence over completeness).

Two evidence-based refinements, documented here so the derivation is auditable:
  - MWGP commands that mwg's EventRunner runs natively (say, ask, wait, setSwitch,
    setVariable, addVariable, move, if) are exercised end to end by the harnesses
    (tools/test-smoke.mjs routing test, tools/test-browser.mjs boots/dialogues/movement on
    every converted game) and rate supported; every other MWGP command keeps partial (the
    dispatch exists, the fidelity of all parameter shapes is not validated in game), and the
    'unsupported' diagnostic marker is not_applicable.
  - Details synthesize the weaker component's own detail so the pipeline row cites the same
    evidence; the source row of that component is reused for provenance.

Only rows whose pipeline is 'unknown' (or missing) are touched; an already-rated pipeline row
is never overwritten, so manual assessments are preserved. Replaced ratings go to
assessment_history. Usage: python references/assess_pipeline_db.py [path-to-db]
"""
import datetime
import os
import sqlite3
import sys

_args = [a for a in sys.argv[1:] if a != '--replay']
REPLAY = len(_args) < len(sys.argv) - 1
DB = _args[0] if _args else os.path.join(os.path.dirname(os.path.abspath(__file__)), 'compatibilite.sqlite')
TODAY = datetime.date.today().isoformat()

NATIVE_MWGP = {'say', 'ask', 'wait', 'setSwitch', 'setVariable', 'addVariable', 'move', 'if'}

# First words of the details this script generates: --replay only re-derives rows carrying one
# of these prefixes, so pipeline rows another pass assessed (its own detail wording) are never
# rewritten here.
OWNERSHIP_PREFIXES = (
    'Commande native de mwg EventRunner', 'Émise par les convertisseurs et acheminée par le player',
    'Marqueur de diagnostic', 'Étape convertie en routeOption', 'Terminaison ou marqueur',
    'Structure de contrôle consommée', "Rien n'arrive de bout en bout", 'Extension ou variante non prise en charge',
    'Chemin de bout en bout partiel', 'Rubrique couverte partiellement', 'Rubrique hors périmètre',
    'Le convertisseur porte la rubrique', 'Présent des deux côtés du pipeline',
    "Comportement d'exécution sans donnée à convertir", 'Cassé de bout en bout',
    'Un chemin de bout en bout existe', 'Dérivé des évaluations',
)


def trim(detail, limit=190):
    """First sentence of a component detail, clipped, to cite it inside the pipeline detail."""
    if not detail:
        return ''
    head = detail.replace('; ', '. ').split('. ')[0].strip()
    if len(head) > limit:
        head = head[:head.rfind(' ', 0, limit)] + '…'
    return head


def derive(cv, pv):
    """Pipeline status from the two component statuses; None when a side is unevidenced."""
    if cv in (None, 'unknown') or pv in (None, 'unknown'):
        return None
    if cv == 'not_applicable' and pv == 'not_applicable':
        return 'not_applicable'
    if cv == 'not_applicable':
        return pv
    if pv == 'not_applicable':
        return cv
    if cv == 'unsupported' or pv == 'unsupported':
        return 'unsupported'
    if cv == 'partial' or pv == 'partial':
        return 'partial'
    return 'supported' if cv == 'supported' and pv == 'supported' else None


def pipeline_row(engine_id, kind, code, name, cv, cd, pv, pd):
    """(status, detail) for one item, or None when the derivation has no evidence."""
    if kind == 'mwgp_command':
        if code == 'unsupported':
            return ('not_applicable', "Marqueur de diagnostic : le player émet un avertissement et continue ; ce n'est pas une fonctionnalité de jeu.")
        if code in NATIVE_MWGP:
            return ('supported', "Commande native de mwg EventRunner, exercée de bout en bout par les harnais (routage test-smoke, boots et dialogues test-browser) sur les formes courantes ; les variantes complexes (par ex. un choix à branches) sont réécrites par le player.")
        status = derive(cv, pv)
        if status is None:
            return None
        return (status, "Émise par les convertisseurs et acheminée par le player (dispatch natif ou méthode de scène) : " + trim(pd) + '.')
    status = derive(cv, pv)
    if status is None:
        return None
    if kind == 'move_command':
        return (status, "Étape convertie en routeOption et exécutée par le player : " + trim(pd) + '.')
    if kind == 'event_command':
        if cv == 'not_applicable' and pv == 'not_applicable':
            return ('not_applicable', "Terminaison ou marqueur de structure sans donnée à convertir ni à exécuter.")
        if status == 'unsupported':
            if name.startswith(('EasyRpg_', 'Maniac_', 'ChangeBattleCommands', 'EnableCombo')):
                return (status, "Extension ou variante non prise en charge de bout en bout : " + trim(cd) + '.')
            return (status, "Rien n'arrive de bout en bout : " + trim(cd) + '.')
        if status == 'supported':
            return (status, "Structure de contrôle consommée à la conversion ; les commandes produites sont exécutées par le player.")
        return (status, "Chemin de bout en bout partiel : " + trim(cd) + ' ; ' + trim(pd) + '.')
    if kind == 'feature':
        if code.startswith('rt:'):
            if status == 'supported':
                return (status, "Présent des deux côtés du pipeline pour les formes courantes : " + trim(pd) + '.')
            if cv == 'not_applicable':
                return (status, "Comportement d'exécution sans donnée à convertir : " + trim(pd) + '.')
            if status == 'unsupported':
                broken = cd if cv == 'unsupported' else pd
                return (status, "Cassé de bout en bout : " + trim(broken) + '.')
            return (status, "Un chemin de bout en bout existe, partiel : " + trim(pd) + '.')
        if cv == 'not_applicable' and pv == 'not_applicable':
            return ('not_applicable', "Rubrique hors périmètre de ce niveau du pipeline pour ce moteur.")
        if pv == 'not_applicable':
            return (status, "Le convertisseur porte la rubrique ; le player n'y a pas de part : " + trim(cd) + '.')
        return (status, "Rubrique couverte partiellement de bout en bout ; les sous-fonctions ne sont pas vérifiées une à une : " + trim(cd) + '.')
    return (status, "Dérivé des évaluations convertisseur et player : " + trim(cd) + ' ; ' + trim(pd) + '.')


db = sqlite3.connect(DB)
db.execute('PRAGMA foreign_keys=ON')
db.execute('''CREATE TABLE IF NOT EXISTS assessment_history (
    id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id), component TEXT NOT NULL,
    old_status TEXT NOT NULL, old_detail TEXT NOT NULL, old_source_id INTEGER, old_assessed_at TEXT NOT NULL,
    changed_at TEXT NOT NULL, reason TEXT NOT NULL)''')

replay = REPLAY
reviewed = db.execute("SELECT value FROM metadata WHERE key='pipeline_reviewed'").fetchone()
replay_date = replay and (reviewed[0] if reviewed else None)

if replay:
    # Polish pass: re-derive only the rows this script assessed on its recorded date, so later
    # manual edits are untouched. History is written only when a status actually changes.
    rows = db.execute('''
        SELECT i.id, i.engine_id, i.kind, i.code, i.name,
               c.status, c.detail, c.source_id,
               p.status, p.detail, p.source_id,
               x.status, x.detail, x.source_id
          FROM items i
          JOIN assessments x ON x.item_id=i.id AND x.component='pipeline' AND x.assessed_at=?
          LEFT JOIN assessments c ON c.item_id=i.id AND c.component='converter'
          LEFT JOIN assessments p ON p.item_id=i.id AND p.component='player'
         WHERE (''' + ' OR '.join(["x.detail LIKE ?"] * len(OWNERSHIP_PREFIXES)) + ''')
         ORDER BY i.engine_id, i.kind, CAST(i.code AS INTEGER)''', (replay_date, *[p + '%' for p in OWNERSHIP_PREFIXES])).fetchall()
else:
    rows = db.execute('''
        SELECT i.id, i.engine_id, i.kind, i.code, i.name,
               c.status, c.detail, c.source_id,
               p.status, p.detail, p.source_id,
               x.status, x.detail, x.source_id
          FROM items i
          LEFT JOIN assessments x ON x.item_id=i.id AND x.component='pipeline'
          LEFT JOIN assessments c ON c.item_id=i.id AND c.component='converter'
          LEFT JOIN assessments p ON p.item_id=i.id AND p.component='player'
         WHERE x.item_id IS NULL OR x.status='unknown'
         ORDER BY i.engine_id, i.kind, CAST(i.code AS INTEGER)''').fetchall()

reason = 'Dérivation du statut pipeline à partir des évaluations convertisseur et player (assess_pipeline_db.py)'
changed = skipped = 0
for (iid, engine_id, kind, code, name, cv, cd, cs, pv, pd, ps, xv, xd, xs) in rows:
    derived = pipeline_row(engine_id, kind, code, name, cv, cd, pv, pd)
    if derived is None:
        skipped += 1
        continue
    status, detail = derived
    source = ps if (ps is not None and pv not in (None, 'not_applicable', 'unknown')) else cs
    if replay:
        if (status, detail, source) != (xv, xd, xs):
            if status != xv:
                db.execute('INSERT INTO assessment_history(item_id,component,old_status,old_detail,old_source_id,old_assessed_at,changed_at,reason) VALUES (?,?,?,?,?,?,?,?)',
                           (iid, 'pipeline', xv, xd, xs, replay_date, TODAY, 'Polissage de la dérivation pipeline (assess_pipeline_db.py --replay)'))
            db.execute('UPDATE assessments SET status=?,detail=?,source_id=?,assessed_at=? WHERE item_id=? AND component=?',
                       (status, detail, source, replay_date, iid, 'pipeline'))
            changed += 1
    elif xv is None:
        db.execute('INSERT INTO assessments VALUES (?,?,?,?,?,?)', (iid, 'pipeline', status, detail, source, TODAY))
        changed += 1
    else:
        db.execute('INSERT INTO assessment_history(item_id,component,old_status,old_detail,old_source_id,old_assessed_at,changed_at,reason) VALUES (?,?,?,?,?,?,?,?)',
                   (iid, 'pipeline', xv, xd, None, TODAY, TODAY, reason))
        db.execute('UPDATE assessments SET status=?,detail=?,source_id=?,assessed_at=? WHERE item_id=? AND component=?',
                   (status, detail, source, TODAY, iid, 'pipeline'))
        changed += 1

if not replay:
    db.execute("INSERT OR REPLACE INTO metadata VALUES ('pipeline_reviewed',?)", (TODAY,))
db.execute("INSERT OR REPLACE INTO metadata VALUES ('pipeline_review_note',?)",
           ('Statut pipeline dérivé du côté le plus faible (unsupported > partial > supported, not_applicable transparent) '
            'des évaluations convertisseur/player existantes ; commandes MWGP natives de mwg EventRunner et marqueur '
            'unsupported évaluées à part. Règles dans assess_pipeline_db.py.',))
db.commit()
print('pipeline assessed:', changed, '| left unknown (no component evidence):', skipped)
print('remaining unknown by kind:', db.execute(
    "SELECT i.kind, COUNT(*) FROM items i JOIN assessments x ON x.item_id=i.id AND x.component='pipeline' "
    "WHERE x.status='unknown' GROUP BY i.kind").fetchall())
print('status counts:', db.execute(
    "SELECT status, COUNT(*) FROM assessments WHERE component='pipeline' GROUP BY status ORDER BY status").fetchall())
print('integrity:', db.execute('PRAGMA integrity_check').fetchone()[0],
      '| foreign key violations:', len(db.execute('PRAGMA foreign_key_check').fetchall()))
db.close()
