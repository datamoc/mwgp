# Ruby2JS utilisé par MWGP

MWGP transpile le Ruby RGSS avec le build JavaScript auto-hébergé de Ruby2JS.
Le convertisseur Node et Studio importent directement le compilateur et les
filtres `Functions`, `Combiner` et `Return`. Le convertisseur navigateur résout
Prism vers son adaptateur WASM inclus dans MWGP. Il ne faut donc pas remplacer
cette dépendance par la gem Ruby seule : elle ne fournit pas le compilateur
JavaScript dont Studio et le Worker navigateur ont besoin.

## Version retenue

La copie présente dans `transpilers/ruby2js-master` annonce `6.0.0-beta` dans
`demo/selfhost/package.json` et dépend de `@ruby/prism` 1.9.0. Le dépôt MWGP ne
conserve toutefois pas le commit amont qui a produit tous les fichiers générés
de cette copie. Son origine exacte n’est donc pas démontrable après coup.

La référence reproductible retenue pour les prochaines mises à jour est le
dépôt [`ruby2js/ruby2js`](https://github.com/ruby2js/ruby2js), branche `master`,
épinglé au commit testé :

```
f3683c429439ae9cc71148b2c708c92055c16d05
```

Ce commit annonce `6.0.0-beta` dans `demo/selfhost/package.json`. Il a été essayé
avec les filtres actuellement utilisés par MWGP : les vérifications Studio ont
réussi, y compris la recompilation fidèle de 1 550 scripts Pokémon Void 0.1.4
et 1 846 scripts Pokémon Void 0.1.5. C’est une validation ciblée, pas une
validation complète d’une mise à jour des filtres ni du Worker navigateur.

La release publiée sur npm/Gem (`5.1.2`) est une autre distribution. Elle ne
doit pas être substituée implicitement au build auto-hébergé 6.0.0-beta.

## Récupérer et reconstruire cette référence

Prérequis : Git, Node.js/npm, Ruby et Bundler. Depuis PowerShell, dans un
répertoire temporaire :

```powershell
$source = Join-Path $env:TEMP 'ruby2js-mwgp'
git clone https://github.com/ruby2js/ruby2js.git $source
git -C $source checkout --detach f3683c429439ae9cc71148b2c708c92055c16d05
Push-Location $source
bundle install
Push-Location (Join-Path $source 'demo/selfhost')
npm ci
npm run build
bundle exec ruby scripts/transpile_filter.rb ../../lib/ruby2js/filter/combiner.rb > filters/combiner.js
bundle exec ruby scripts/transpile_filter.rb ../../lib/ruby2js/filter/return.rb > filters/return.js
Pop-Location
Pop-Location
```

`npm run build` génère le compilateur auto-hébergé, le chargeur Prism navigateur
et les filtres standards, dont `Functions`. Les deux commandes supplémentaires
génèrent les filtres `Combiner` et `Return` employés par MWGP. La dépendance
Prism 1.9.0 est installée par `npm ci` conformément au lockfile de cette
référence.

Avant d’importer une nouvelle génération dans `transpilers/`, conserver le
commit épinglé, vérifier le diff des artefacts utilisés par MWGP, puis lancer au
minimum `node tools/test-studio-code.mjs` et les vérifications du convertisseur
navigateur documentées dans [browser-converter.md](browser-converter.md). Mettre
à jour le commit épinglé dans ce document seulement après ces vérifications.

## Fichiers consommés

- `demo/selfhost/ruby2js.js` : compilateur auto-hébergé et exports `convert`,
  `parse` et `Filter`.
- `demo/selfhost/filters/functions.js`, `combiner.js`, `return.js` : filtres
  importés par les outils RGSS.
- `demo/selfhost/node_modules/@ruby/prism/` : Prism utilisé par Node et source
  de l’adaptateur navigateur.
- `demo/selfhost/prism_browser.js` : chargeur WASM navigateur produit par le
  build amont ; le Worker MWGP résout cette branche vers
  `src/converter-browser/prism.js`.

La licence Ruby2JS est MIT. L’export HTML autonome reprend aussi l’avis de
licence depuis `transpilers/ruby2js-master/LICENSE`.
