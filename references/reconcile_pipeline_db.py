"""Re-derive 'pipeline' cells that contradict their components (pipeline unsupported while the converter and
the player are both rated above unsupported). Same rule as assess_pipeline_db.py: unsupported beats everything,
not_applicable is transparent, otherwise the weaker side wins. Old ratings go to assessment_history."""
import datetime, sqlite3
from pathlib import Path
DB = Path(__file__).resolve().parent / 'compatibilite.sqlite'
today = datetime.date.today().isoformat()
db = sqlite3.connect(DB)
rank = {'unsupported': 0, 'partial': 1, 'supported': 2}
rows = db.execute("""select i.id, cv.status, pl.status, pp.status, pp.detail, pp.source_id, pp.assessed_at, cv.source_id
 from items i join assessments cv on cv.item_id=i.id and cv.component='converter'
 join assessments pl on pl.item_id=i.id and pl.component='player'
 join assessments pp on pp.item_id=i.id and pp.component='pipeline'
 where pp.status='unsupported' and cv.status not in ('unsupported','unknown') and pl.status not in ('unsupported','unknown')""").fetchall()
n = 0
for item, cv, pl, pp, detail, src, at, cvsrc in rows:
    sides = [s for s in (cv, pl) if s != 'not_applicable']
    new = min(sides, key=rank.get) if sides else 'not_applicable'
    db.execute('INSERT INTO assessment_history(item_id,component,old_status,old_detail,old_source_id,old_assessed_at,changed_at,reason) VALUES (?,?,?,?,?,?,?,?)',
               (item, 'pipeline', pp, detail, src, at, today, 'Cellule pipeline contredite par ses composants : réévaluée'))
    db.execute("UPDATE assessments SET status=?,detail=?,source_id=?,assessed_at=? WHERE item_id=? AND component='pipeline'",
               (new, f'Dérivé du plus faible des deux composants (convertisseur {cv}, player {pl}) ; ancienne évaluation conservée dans l’historique.', cvsrc, today, item))
    n += 1
db.commit(); print('reconciled', n)

# Second pass (decision of 2026-11-01): the pipeline never exceeds the weaker of its two components. A pipeline rated 'supported' while the
# converter or the player is only 'partial' (mostly the project's own global classification kept from the first snapshot) is capped at
# 'partial'; not_applicable is transparent. The old rating and detail stay in assessment_history and at the end of the new detail.
capped = db.execute("""select i.id, cv.status, pl.status, pp.detail, pp.source_id, pp.assessed_at, cv.source_id
 from items i join assessments cv on cv.item_id=i.id and cv.component='converter'
 join assessments pl on pl.item_id=i.id and pl.component='player'
 join assessments pp on pp.item_id=i.id and pp.component='pipeline'
 where pp.status='supported' and (cv.status='partial' or pl.status='partial')""").fetchall()
for item, cv, pl, detail, src, at, cvsrc in capped:
    db.execute('INSERT INTO assessment_history(item_id,component,old_status,old_detail,old_source_id,old_assessed_at,changed_at,reason) VALUES (?,?,?,?,?,?,?,?)',
               (item, 'pipeline', 'supported', detail, src, at, today, 'Pipeline plafonné par le plus faible de ses composants (décision du 2026-11-01)'))
    db.execute("UPDATE assessments SET status='partial',detail=?,source_id=?,assessed_at=? WHERE item_id=? AND component='pipeline'",
               (f'Plafonné par le plus faible des deux composants (convertisseur {cv}, player {pl}) ; l’ancienne cote « supported » (classification globale du projet) est conservée dans l’historique. Détail précédent : {detail}', cvsrc, today, item))
db.commit(); print('capped', len(capped))
