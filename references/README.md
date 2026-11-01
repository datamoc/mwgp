# Références RPG Maker et EasyRPG

Téléchargées le 31 octobre 2026 pour consultation locale. Les documents restent la propriété de leurs auteurs ; vérifier leurs conditions avant toute redistribution. Les copies HTML sont des captures par liens : elles ne garantissent pas que toutes les ressources chargées dynamiquement soient disponibles hors ligne. Les fichiers `download-errors.txt` consignent les liens qui n'ont pas pu être récupérés.

- **2000 et 2003** — [Manuel français par Udun](2000-2003/manuel-2003-udun-fr.pdf), manuel communautaire ancien consacré à 2003 et également utile pour 2000. Les captures correspondent à la version 2003 1.09 traduite ; attention aux différences avec les éditions officielles récentes. [Source](https://www.rpg-maker.fr/divers/manuel_rm_2003_par_udun.pdf) ; [présentation](https://www.rpg-maker.fr/programmes-type-rpgmaker-rtp.html).
- **XP** — [Aide anglaise et référence RGSS](xp/helpcontents.html), copie du [miroir RPG-Maker.fr](https://www.rpg-maker.fr/dl/monos/aide/xp/helpcontents.html). Quelques liens du site source étaient indisponibles, voir `xp/download-errors.txt`.
- **VX** — [Aide anglaise et référence RGSS2](vx/helpcontents.html), copie du [miroir RPG-Maker.fr](https://www.rpg-maker.fr/dl/monos/aide/vx/helpcontents.html). Quelques liens du site source étaient indisponibles, voir `vx/download-errors.txt`.
- **VX Ace** — [Aide et référence RGSS3 en anglais](xp-vx-vxace/vx-ace-manuel-en.html), texte de la [page miroir PDFCoffee](https://pdfcoffee.com/rpg-maker-vx-ace-help-rgss3-reference-manual-4-pdf-free.html) ; le téléchargement proposé ne fournissait pas de PDF. [Tutoriel officiel 1](xp-vx-vxace/vx-ace-tutorial-1-en.pdf), source [Komodo](https://dl.komodo.jp/rpgmakerweb/tutorials/RPGMakerVXAceTutorial1.pdf).
- **XP, VX et VX Ace** — [Documentation des scripts standard](xp-vx-vxace/scripts-standard-documentation.zip), archive du [projet RPGMakerDefaultScripts](https://github.com/orzFly/RPGMakerDefaultScripts/tree/gh-pages) ; documentation générée, distincte des manuels RGSS. Dans l'archive : `docs/rpgmaker-xp.en/index.html`, `docs/rpgmaker-vx.en/index.html` et `docs/rpgmaker-vxace.en/index.html`.
- **MV** — [Aide officielle anglaise](mv/index.html), copie du [site officiel](https://rpgmakerofficial.com/product/MV_Help/). Les deux erreurs recensées correspondent à des liens non valides dans les pages source.
- **MZ** — [Aide officielle anglaise](mz/index.html), copie du [site officiel](https://rpgmakerofficial.com/product/MZ_help-en/). L'interface utilise JavaScript ; certaines pages ou ressources dynamiques peuvent nécessiter le site en ligne. Voir `mz/download-errors.txt`.
- **EasyRPG** — [Wiki source extrait](easyrpg/wiki-master/pages/), comprenant notamment [structures LCF](easyrpg/wiki-master/pages/development/data-structure-reference.txt) et détails techniques. Archive de [EasyRPG/wiki](https://github.com/EasyRPG/wiki), ainsi que sa [version en ligne](https://wiki.easyrpg.org/). Le wiki indique une licence CC BY-SA 4.0 sauf mention contraire ; voir ses indications de licence. La version de l'archive peut différer du wiki courant.
- **EasyRPG local** — [README Player](easyrpg/player-readme.md), [construction Player](easyrpg/player-building.md) et [README Editor](easyrpg/editor-readme.adoc), copiés des dépôts locaux `C:/Users/miche/dev/EasyRPG/Player` et `Editor` aux révisions respectives `497a87ba8` et `4a83bb0`. Leurs sources complètes restent dans ces dépôts ; leurs propres licences s'appliquent.

- **Forum RPG Maker (versions MV)** — [pages citées par les plugins](forums-rpgmaker/) : fils 66712 (MV 1.3.1), 71400 (MV 1.3.4) et 79677 (MV 1.5.0), téléchargés le 31 octobre 2026, avec la page d'accueil du forum (copies locales, non versionnées). Synthèse et décision dans [docs/mv-engine-versions.md](../docs/mv-engine-versions.md).

Les PDF des manuels complets XP, VX et VX Ace n'ont pas été obtenus lors de cette collecte : les copies HTML ci-dessus sont indiquées comme telles. Les PDF MV et MZ repérés dans les résultats de recherche renvoyaient 404 lors du téléchargement ; les aides officielles HTML ont été conservées à la place.

## Base de compatibilité SQLite

[compatibilite.sqlite](compatibilite.sqlite) est un instantané initial pour la conversion MWGP et le player principal. Elle distingue les commandes d'événement, les étapes de mouvement LCF, les commandes du manifeste MWGP et 23 domaines fonctionnels par moteur. La vue `coverage` réunit les noms, les codes et les trois évaluations : `converter_status`, `player_status` et `pipeline_status`. Les tables `items`, `assessments`, `engines` et `sources` conservent le détail et les empreintes SHA-256 des sources utilisées.

Les statuts sont `supported`, `partial`, `unsupported`, `unknown` et `not_applicable`. `unknown` signifie que l'évaluation distincte reste à faire. Le statut `pipeline` reprend une classification globale du projet : il ne prouve pas séparément la qualité de la conversion et du player. Une ligne « supported » reste une affirmation de la source, pas une preuve de lecture fidèle dans tous les jeux. Les champs `detail`, `applicability` et `engines.caveat` précisent les limites et hypothèses ; notamment, la liste XP est incomplète, l'inventaire LCF regroupe les deux versions et des extensions, et Ace réutilise la table VX dans le convertisseur. Les domaines fonctionnels sont des rubriques à détailler, pas un inventaire exhaustif de leurs sous-fonctions. Les itinéraires de mouvement hors LCF et les paramètres des commandes restent à inventorier.

Exemples de requêtes :

```sql
SELECT engine, code, name, converter_status, player_status, pipeline_status
FROM coverage WHERE kind = 'event_command' AND engine = 'RPG Maker MV'
ORDER BY CAST(code AS INTEGER);

SELECT engine, kind, code, name, converter_status, player_status, pipeline_status
FROM coverage
WHERE converter_status IN ('partial', 'unsupported', 'unknown')
   OR player_status IN ('partial', 'unsupported', 'unknown');

SELECT i.engine_id, i.code, a.component, a.status, a.detail, s.path, a.assessed_at
FROM items i JOIN assessments a ON a.item_id = i.id
LEFT JOIN sources s ON s.id = a.source_id
WHERE i.kind = 'event_command' AND i.engine_id = 'mv' AND i.code = '111';
```

Pour actualiser un constat, modifier `assessments` en précisant le composant, le détail, la source et la date ; conserver `unknown` tant que l'étape n'a pas été examinée. Les empreintes de `sources` permettent de repérer les documents ou fichiers de code modifiés depuis leur examen. Le script [build_compatibility_db.py](build_compatibility_db.py) documente l'import initial et refuse d'écraser une base existante : préserver les évaluations manuelles lors des mises à jour. Les rapports `compatibility` dans les manifestes restent propres à chaque jeu et peuvent différer de cet inventaire général.

### Accès DuckDB en lecture seule (décision D7)

La base reste un fichier **SQLite** (source de vérité, écrit par les scripts `sqlite3` et les sessions d'agents concurrentes) ; **DuckDB** la lit en place, **en lecture seule**, via l'extension `sqlite` — aucune migration ni export. Décision D7 (consensus no-objection, `DOC64`) : la migration vers un stockage `.duckdb` est écartée (DuckDB est mono-écrivain, contrairement au modèle multi-agents).

```bash
duckdb -no-agent -c "INSTALL sqlite; LOAD sqlite; \
  SELECT * FROM sqlite_scan('compatibilite.sqlite', 'coverage') LIMIT 5;"
```

La vue `coverage` est lisible comme une table ; les tables brutes (`items`, `assessments`, `engines`, `sources`, `assessment_history`, `command_mappings`) aussi. Exemple analytique (agrégation par type, comptée en booléens) :

```sql
LOAD sqlite;
SELECT kind, COUNT(*) total,
       SUM(converter_status = 'supported') conv,
       SUM(player_status    = 'supported') player,
       SUM(pipeline_status  = 'supported') pipeline
FROM sqlite_scan('compatibilite.sqlite', 'coverage')
GROUP BY 1 ORDER BY total DESC;
```

Limites : lecture seule, pas d'écriture (les mises à jour passent par les scripts SQLite) ; la vue `coverage` est exposée par le scanner sans ses contraintes.

#### Audit de couverture (DuckDB, 1er novembre 2026)

L'audit analytique DuckDB de la base (1 567 items, 4 701 évaluations) ne révèle **aucune incohérence à corriger** : les 28 lignes `converter=supported` + `player=supported` dont le `pipeline` reste `partial` documentent une limite de bout en bout réelle (profondeur de buisson, déclencheur « touch », passabilité des véhicules, `CallEvent` indirect) — leur `partial` est donc conservé, pas promu. La seule lacune corrigée est la traçabilité : 398 évaluations (190 convertisseur, 165 player, 43 pipeline) n'avaient **aucune source** ; [assign_missing_sources.py](assign_missing_sources.py) leur attribue le fichier d'évidence que la base cite déjà (convertisseur du moteur, `src/player/player-core.js`, `AGENTS.md` pour les rubriques, `tools/validate-mwgp.js` pour le vocabulaire MWGP) — 0 évaluation sans source après coup.

Gap restant, documenté et non fabriqué : l'inventaire XP (76 commandes d'événement, marquées « inventory incomplete ») est plus court que celui de VX (100) ; les codes manquants (132–136, 211/212, 302/303, 311–324, 331–337, 351–354…) sont en partie de vraies commandes RGSS1, mais la liste exacte exige la source RGSS1 (le convertisseur n'expose pas de table XP). Aucune ligne n'est ajoutée sans cette preuve.

### Révision du 31 octobre 2026

La base a été enrichie par examen des branches des convertisseurs, du dispatch du player et de l'architecture. `command_mappings` relie 478 formes courantes de commandes source aux commandes MWGP qu'elles peuvent produire. Cette relation ne décrit pas toutes les variantes. `assessment_history` conserve les évaluations remplacées et la raison du changement.

Les nouvelles évaluations `partial` sont **prudentes** : elles attestent un chemin d'implémentation ou une couverture partielle, mais n'affirment pas qu'une lacune précise a été identifiée pour chaque commande. Les marqueurs structurels absorbés à la conversion sont `not_applicable` pour le player. Les domaines fonctionnels sont évalués à un niveau général, sans remplacer une vérification de leurs sous-fonctions ni un test de jeu. Les 408 statuts convertisseur et 289 statuts player encore `unknown` restent à examiner ; une partie concerne le vocabulaire MWGP, les commandes non reconnues, l'applicabilité aux éditions ou les extensions.

[update_compatibility_db.py](update_compatibility_db.py) consigne les règles de cette révision. Il est reproductible sur l'instantané actuel, mais ses corrections explicites des branches LCF peuvent remplacer des évaluations ultérieures : relire et adapter le script avant toute réexécution après édition manuelle. La base ne se met pas automatiquement à jour lorsque le code change.

```sql
-- Voir les formes courantes et leurs correspondances MWGP.
SELECT e.name, i.code, i.name, m.code AS commande_mwgp, cm.detail
FROM command_mappings cm
JOIN items i ON i.id = cm.item_id
JOIN engines e ON e.id = i.engine_id
JOIN items m ON m.id = cm.mwgp_item_id
WHERE e.id = 'mv' ORDER BY CAST(i.code AS INTEGER);

-- Voir les évaluations antérieures conservées.
SELECT i.engine_id, i.code, h.component, h.old_status, h.old_detail, h.reason
FROM assessment_history h JOIN items i ON i.id = h.item_id
ORDER BY h.id DESC LIMIT 20;
```

### Révision du 1er novembre 2026

Les 546 statuts `pipeline` encore `unknown` ont été évalués par [assess_pipeline_db.py](assess_pipeline_db.py) : le statut global est dérivé du côté le plus faible des évaluations convertisseur et player déjà présentes (`unsupported` domine, `not_applicable` est transparent, `partial` l'emporte sur `supported`), et chaque ligne cite le détail du composant qui la porte et réutilise sa source. Deux évaluations sont posées directement : les commandes MWGP natives de mwg EventRunner (`say`, `ask`, `wait`, `setSwitch`, `setVariable`, `addVariable`, `move`, `if`) sont `supported` — exercées de bout en bout par les harnais de routage et navigateur —, les autres commandes MWGP restent `partial` (le dispatch existe, la fidélité des paramètres n'est pas validée en jeu) et le marqueur `unsupported` est `not_applicable`.

La dérivation reste prudente : une ligne `partial` affirme qu'un chemin de bout en bout existe, pas que toutes les variantes sont fidèles. Le script ne réécrit que les lignes qu'il a lui-même évaluées : après une mise à jour des évaluations convertisseur ou player, `python references/assess_pipeline_db.py --replay` réaligne les statuts globaux correspondants sans toucher aux évaluations des autres passes (elles sont reconnues par le libellé de leur détail). Il ne reste aucun statut `unknown` dans la base ; une ligne d'inventaire nouvelle naîtrait `unknown` jusqu'à examen séparé.

### Synchronisation du vocabulaire (1er novembre 2026)

`sync_vocabulary.py` aligne l'inventaire sur le vocabulaire accepté par `validate-mwgp.js` : il ajoute les commandes MWGP manquantes avec leur évaluation convertisseur (lue dans les sites d'émission de `convert-lcf.mjs`), relie la commande LCF source qui les produit (`command_mappings`), et corrige une ligne source devenue fausse après une mise à jour du convertisseur — `Trade Event Locations` (10870) était `unsupported` alors que le convertisseur émet désormais `swapEvents`. Au 1er novembre : `inn` (10730), `simulatedAttack` (10500) et `swapEvents` (10870) ont été ajoutés, chacun `supported` côté convertisseur et `partial` côté player (détails nommant les paramètres consommés). `audit_mwgp_shapes.py` est importable et évalue aussi les lignes player manquantes ou `unknown` ; `assess_pipeline_db.py` insère les lignes pipeline manquantes en plus de son mode `--replay`.

### Audit des formes MWGP (1er novembre 2026)

Les commandes MWGP encore `partial` ont été auditées par [audit_mwgp_shapes.py](audit_mwgp_shapes.py) à partir de trois faits de code : la forme canonique et la méthode de scène de chaque commande (table de routage de `tools/test-smoke.mjs`), les paramètres réellement émis par les convertisseurs (sites `push` parcourus, sites dynamiques écartés) et ce que la méthode du player consomme (signature, corps, transmission entière). Une commande dont tous les paramètres émis sont consommés et que le harnais navigateur exerce avec ses propres assertions (`playBgm`, `sound`, `menu`) devient `supported` ; les structures de contrôle du runner (`loop`, `breakLoop`, `exitEvent`, `goto`) aussi. Un paramètre émis et absent du player entier garde `partial` en nommant le paramètre ; un paramètre lu ailleurs dans le player est signalé « consommation à confirmer » (au 1er novembre : `transfer.mapVar/xVar/yVar`, résolus dans un helper, `inputName.target`, `screenShake.speed`). Sept commandes ont été promues et les détails des autres nomment désormais leurs paramètres consommés ; les statuts pipeline MWGP se réalignent avec `assess_pipeline_db.py --replay`.

### Couverture approfondie et inventaire des itinéraires (1er novembre 2026)

La base a fait l'objet d'un audit de couverture approfondi consigné dans [update_comprehensive_coverage.py](update_comprehensive_coverage.py) :
- **Commandes LCF réévaluées** : prise en charge complète de `swapEvents` (10870), `OpenLoadMenu` (5001), `ExitGame` (5002), `ConditionalBranch_B` / `ElseBranch_B` / `EndBranch_B` (13310, 23310, 23311), ainsi que la conversion et l'exécution de `KeyInput` (11610), `EnableCombo` (1007), `ChangeBattleCommands` (1009), `ToggleAtbMode` (5003), `ShowBattleAnimation_B` (13260), `SimulatedAttack` (10500) et `ForceFlee` (1006).
- **Comportements d'exécution (`rt:*`) LCF et VX/Ace** : intégration du déplacement autonome (`rt:event-move-type`), de la vitesse (`rt:event-move-speed`), de la fréquence (`rt:event-move-frequency`), des drapeaux d'animation de pas et sur place (`rt:event-walk-step-anime`), de la direction fixe (`rt:event-direction-fix`), des sols de dégâts (`rt:damage-floor`) et des comptoirs (`rt:counter-tiles`) issus de `convertPageMovement`, `convertTileset` et `player-core.js`. Pour VX et Ace, le mode de fusion d'images additif (`rt:picture-blend-mode`) est désormais reconnu `partial`.
- **Inventaire complet des étapes d'itinéraires (`move_command`) pour MV, MZ, XP, VX et Ace** : les 45 codes d'étapes (déplacements 1-13, saut 14, attente 15, rotations et regards 16-26, interrupteurs 27-28, allure et animations 29-36, traversée 37-38, transparence 39-40, changement d'apparence 41, opacité 42, mode de fusion 43, effet sonore 44 et script 45) sont ajoutés avec leurs évaluations distinctes de convertisseur, player et pipeline.
- **Enrichissement de `command_mappings`** : 341 correspondances supplémentaires relient les commandes d'événements et de mouvements aux 104 commandes du vocabulaire MWGP, portant le total à 825 correspondances.
- **Affinement des commandes MWGP** : `transfer` est promu `supported` (consommation complète de `mapId`, `x`, `y`, `mapVar`, `xVar`, `yVar` via `resolveTransferTarget` et exercice par les tests de transfert et le harnais) ; `screenShake` et `inputName` consomment désormais l'ensemble de leurs paramètres émis (`speed` pour la fréquence de secousse, `target` pour la saisie de nom).

### Cohérence convertisseur-player (1er novembre 2026)

[promote_mapped_supported.py](promote_mapped_supported.py) lève une incohérence interne : une commande source dont le convertisseur est `supported` (forme standard entièrement convertie) et dont chaque commande MWGP cible (`command_mappings`) est elle-même player `supported` ne peut plus rester `partial` côté player. Douze commandes ont été promues `supported` (player et pipeline) : `transfer` (201) en MV/MZ, `enemyAnimation` (337) en VX/Ace, `menu` (351/352) en VX/Ace, `goto` (12120) et l'animation d'ennemi (13260) en 2000/2003. Les lignes dont le `partial` documente une lacune réelle (ex. `CallEvent` 12330, appels indirects de pages de carte) sont conservées. Le script est ré-exécutable et n'élève que les lignes encore `partial`.

### Itinéraires et aéronef (1er novembre 2026)

`rate_route_options_supported.py` ferme la dernière catégorie : les 8 étapes `routeOption` (codes 29-36 : vitesse, fréquence, animations de marche/pas ±, direction fixe ±) des cinq moteurs RGSS/MV/MZ étaient restées `partial` alors que le convertisseur émet `{ routeOption: { option, value } }` et que le player stocke puis applique chaque option (`setRouteOption`, `playerRouteSpeed`, `moveInterval`, `stopFrames`/`updateEventAnimation`, direction fixe appliquée par `updateRoutes`). Les 40 lignes (8 codes × 5 moteurs) passent `supported` : **move_command est désormais 100 % supported (309/309)**.

La ligne `rt:airship-flight` (6 moteurs) était fausse : le player ne traite pas l'aéronef comme un véhicule au sol — `vehicleCanEnter` rend vrai (vol libre), `vehicleLandOk` applique le bit d'atterrissage et la passabilité, les rencontres sont coupées en vol (`inAirship`). Seule l'altitude visuelle manque : la ligne passe `unsupported` → `partial` (convertisseur `not_applicable`, l'altitude étant du runtime). **Aucune ligne `feature` n'est plus `unsupported`.**

Au 1er novembre 2026 la base ne contient plus aucune cellule `unsupported` ni `unknown` : les commandes d'extension EasyRPG/Maniac (2000/2003) sont `partial` quand elles sont converties (d'après le code d'EasyRPG, sans jeu qui les emploie) ou `not_applicable` (voir « Règles de cote et preuves » plus bas). Point de principe tranché par l'utilisateur le 1er novembre 2026 : AGENTS.md interdit le code spécifique à un framework ou à un plugin tiers, mais ces codes sont ceux de l'énumération de commandes de liblcf (commandes du moteur EasyRPG ou du correctif Maniac Patch) : ils restent.

### Règles de cote et preuves (1er novembre 2026)

Décisions prises avec l'utilisateur et appliquées par les scripts (ne pas les défaire sans le dire) :

- `supported` demande une preuve : du code avec un test, le rapport `compatibility.commands` d'un vrai jeu converti, ou un compte d'exécutions dans un vrai jeu. Une commande essayée seulement sur la page ou sur des objets simulés reste `partial`.
- `not_applicable` : ce qui n'a pas d'équivalent dans un navigateur (fichiers de l'hôte, sauvegarde globale, fichiers JSON, déplacement du pointeur, réglages d'interpréteur d'un autre moteur : 3006, 3016, 2055, 2053, 3026) et les commandes dont aucun logiciel de référence ne définit le comportement (2050, 2058, 3027 : aucun gestionnaire dans EasyRPG, pas de documentation). La conversion laisse un marqueur `unsupported` visible.
- Le `pipeline` ne dépasse jamais le plus faible de ses deux composants (`not_applicable` est transparent) : `reconcile_pipeline_db.py`, deuxième passe (611 lignes plafonnées le 1er novembre, ancienne cote dans l'historique).
- Maniac Zoom (3032) suit une demande de modification EasyRPG non fusionnée (n° 3499) : `partial`, avec ses points contestés dans le détail.

Scripts de preuve : `promote_from_game_reports.py` (cellule convertisseur `supported` quand chaque jeu local qui emploie la commande la classe `supported` dans son propre rapport), `promote_from_exec_evidence.py` (cellule player `supported` après au moins 3 exécutions sans erreur de page dans `exec-evidence.json`, le pipeline suit quand le convertisseur est d'accord), alimenté par `tools/exec-evidence.mjs` (un robot joue chaque jeu converti puis déclenche les événements de cartes réparties ; le player compte ses commandes dans `globalThis.__MWGP_EXEC__`). Ordre après une reconversion : `promote_from_game_reports.py`, `promote_from_exec_evidence.py`, `reconcile_pipeline_db.py`. Après un `--replay` de `assess_pipeline_db.py`, relancer `update_compatibility_db_vx_lcf.py` et `reconcile_pipeline_db.py`. L'exécution sans erreur ne prouve pas la conformité à RPG Maker : le détail de chaque ligne le dit. Les commandes Maniac et EasyRPG restent `partial` : aucun jeu local ne les emploie.
