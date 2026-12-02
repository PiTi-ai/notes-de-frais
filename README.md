# Notes de frais

Application web installable sur téléphone (PWA) pour préparer la fiche mensuelle de notes de frais :

- 📷 photo du ticket → date, montant TTC, TVA et rubrique lus automatiquement (API Claude) ;
- 🎤 dictée ou saisie des compléments (invités, catégorie, société, n° de chantier…) ;
- 📄 génération de la fiche au format A4 paysage, fidèle au modèle papier, à imprimer et coller sur l'enveloppe ;
- 🗂️ historique des fiches archivées par mois, photos des tickets conservées ;
- ⚠️ alertes : justificatif « provisoire » ou raturé, doublon, dépassement des lignes (feuille supplémentaire), rappel de fin de mois.

Les données restent **uniquement sur le téléphone** (IndexedDB). Pensez à exporter une sauvegarde de temps en temps (onglet Historique).
La rubrique « Frais routiers » est laissée vierge sur la fiche, à compléter à la main.

## Développement

```bash
npm install
npm run dev
```

## Déploiement

Chaque push sur `main` publie l'application sur GitHub Pages (`.github/workflows/deploy.yml`).
Dans le dépôt GitHub : Settings → Pages → Source : **GitHub Actions**.
