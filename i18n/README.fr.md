<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/sosie-logo-white.svg">
    <img alt="Sosie" src="../assets/sosie-logo-black.svg" height="56">
  </picture>
</h1>

[![npm version](https://img.shields.io/npm/v/@sosie/cli)](https://www.npmjs.com/package/@sosie/cli) [![CI](https://github.com/monkilabs/sosie/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/monkilabs/sosie/actions/workflows/ci.yml?query=branch%3Amain) [![Node version](https://img.shields.io/node/v/@sosie/cli)](https://nodejs.org/) [![License](https://img.shields.io/npm/l/@sosie/cli)](https://github.com/monkilabs/sosie/blob/main/LICENSE)

[English](../README.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md) · **Français** · [Deutsch](README.de.md) · [简体中文](README.zh-CN.md)

*Traduction du [README anglais](../README.md), qui fait foi en cas de différence. Les documents vers lesquels il renvoie sont en anglais.*

**Votre agent IA voit un double de vos données. Jamais les vraies.**

![Les lignes d'une même requête, deux fois : telles que la base les contient, et telles que l'agent les voit à travers Sosie. Kim Lindqvist est Isaac Homenick V dans les deux commandes.](../assets/sosie-double.png)

[Regardez-le fonctionner, en 45 secondes](https://monkilabs.github.io/sosie/#demo) (en anglais).

Sosie est un proxy qui tourne sur votre machine. Vous donnez à votre agent l'adresse de Sosie au lieu de celle de votre base de données ou de votre API, et chaque valeur qu'il lit revient sous la forme d'une fausse valeur réaliste. Dans une colonne et dans les clés étrangères qui y renvoient, la même vraie valeur donne toujours la même fausse valeur : les jointures fonctionnent toujours, et le code écrit avec les fausses valeurs tourne sur les vraies données.

Il fonctionne avec **PostgreSQL, MySQL, MongoDB, SQL Server, REST et GraphQL**. Il ne fait que lire, et n'envoie rien à personne, pas même à nous.

## Essayez-le

Il vous faut Node 24 ou 26. Lancez ceci dans votre propre terminal, pas dans celui de votre agent :

```sh
npx -y @sosie/cli
```

Appuyez sur Entrée à la première question, puis encore une fois quand il propose de télécharger un petit Postgres (10 Mo, une seule fois). Sosie démarre sur une boutique d'exemple, n'écrit rien dans votre dossier et montre une requête deux fois :

```
  In the database:
    Kim Lindqvist        kim@lindqvist.example          shipped    2247.60
    Giulia Marchetti     giulia@marchetti.example       cancelled  189.00

  What your agent sees:
    Nathan Homenick DVM  alana_russel@example.org       shipped    5835.42
    Edmund Kunde         afton.halvorson90@example.org  cancelled  613.45
```

## Utilisez-le sur vos propres données

**1. Démarrez-le** avec la même commande, dans le dossier de votre projet. Collez votre chaîne de connexion quand il la demande (la saisie est masquée). Le plus sûr est un compte en lecture seule. Sosie n'enregistre jamais cette chaîne : il écrit un `sosie.yml` qui y fait référence par une variable, et vous pouvez committer ce fichier. La fois suivante, collez de nouveau la chaîne, ou définissez d'abord la variable sans la laisser dans l'historique de votre shell :

```sh
read -rs APP_URL && export APP_URL
```

**2. Utilisez l'adresse qu'il affiche** partout où vous utilisiez la vraie : dans votre agent, votre application, ses tests ou `psql`.

```sh
psql postgres://localhost:7674/app -c 'SELECT email, status FROM orders JOIN users ON users.id = user_id'
```

**3. Connectez votre assistant.** Dans Claude Code :

```sh
claude plugin marketplace add monkilabs/sosie
claude plugin install sosie@sosie
```

[Copilot, Cursor, Codex et tout client MCP](https://monkilabs.github.io/sosie/docs/mcp-and-scan/) fonctionnent aussi.

Vous préférez que votre agent vous guide ? Collez-lui ceci. Il ne demande jamais de mot de passe :

> Set up Sosie with me by following https://monkilabs.github.io/sosie/llms.txt

## Commandes

| Commande | Ce qu'elle fait |
| --- | --- |
| `sosie` | Démarre Sosie. La première fois, il demande quoi lire, ou vous montre l'exemple |
| `sosie init` | Écrit seulement `sosie.yml` |
| `sosie mcp` | Le serveur MCP qu'un assistant exécute |
| `sosie scan <path>` | Cherche dans les transcriptions et les logs de vraies valeurs que Sosie a remplacées |

Mettez `npx @sosie/cli` à la place de `sosie`, ou installez-le une fois avec `npm i -g @sosie/cli`.

## Réglages

Il n'y a qu'un fichier, `sosie.yml`. Il indique ce que Sosie lit et les champs qui gardent leurs vraies valeurs. Votre code en a besoin pour toute valeur qu'il compare, comme `status = 'paid'` :

```yaml
pass:
  - orders.status

sources:
  app:
    upstream: ${APP_URL}
```

Une deuxième base de données ou une API se place aussi sous `sources`. Une personne a les mêmes fausses valeurs dans toutes les sources. [Tous les réglages](https://monkilabs.github.io/sosie/docs/configuration/).

## Ce qu'il lit

[PostgreSQL](https://monkilabs.github.io/sosie/docs/postgres/) 15 à 18, [MySQL](https://monkilabs.github.io/sosie/docs/mysql/) 8.4 et 9, [MongoDB](https://monkilabs.github.io/sosie/docs/mongodb/) 6.0 à 8.0, [SQL Server](https://monkilabs.github.io/sosie/docs/sqlserver/) 2019 à 2025, et les API [REST](https://monkilabs.github.io/sosie/docs/rest/) et [GraphQL](https://monkilabs.github.io/sosie/docs/graphql/). Chaque page montre comment créer un compte en lecture seule.

## Bon à savoir

- **Une fausse valeur retrouve sa ligne.** `WHERE email = 'van29@example.com'` lit la vraie ligne derrière cette fausse valeur. Dans une grande table, deux personnes peuvent avoir le même faux prénom : vous trouvez alors l'une des deux.
- **Après une migration, redémarrez Sosie.** Il ne lit les tables qu'une fois, au démarrage.
- **L'ordre et les intervalles suivent les vraies valeurs :** une liste triée de fausses valeurs paraît donc en désordre.
- **`LIKE '%van%'` ne trouve pas les fausses valeurs,** car il filtre les vraies.
- **Ce qu'une requête calcule est aussi une fausse valeur,** comme `sum(total)`. Seul `count(…)` est vrai.
- **Le JSON qu'une requête construit est remplacé à part.** Un `id` dans `json_agg(…)` désigne quelqu'un d'autre que la colonne `id`. Sélectionnez plutôt les colonnes.
- **Les écritures et `EXPLAIN` sont refusés.** Un plan de requête montrerait de vraies valeurs.

## Ce contre quoi il ne protège pas

- **Un agent qui cherche à deviner.** Les filtres portent sur les vraies données : de nombreuses requêtes de type oui/non peuvent révéler une valeur.
- **Un agent sur la même machine qui se met à fouiller.** Il peut lire ce que vous pouvez lire, vos identifiants compris. Contre cela, [faites tourner Sosie sur une autre machine](https://monkilabs.github.io/sosie/docs/security/#where-to-run-it).
- **Ce qui n'est jamais passé par Sosie,** comme un fichier de log qui contient de vrais noms.
- **Les booléens et les libellés d'énumération,** comme un rôle. Ils sont seulement mélangés entre eux, et certains reviennent donc tels quels.
- **Ce que quelqu'un a écrit dans la structure,** comme un nom dans le commentaire d'une colonne. Les noms des tables et des colonnes restent tels quels.

[Sécurité](https://monkilabs.github.io/sosie/docs/security/) en dit plus, et précise ce que Sosie garde sur votre machine.

## Pour aller plus loin

- [Premiers pas](https://monkilabs.github.io/sosie/docs/), [comment les fausses valeurs sont créées](https://monkilabs.github.io/sosie/docs/how-it-works/) et [Sosie comparé à d'autres outils](https://monkilabs.github.io/sosie/docs/comparison/)
- [Contribuer](../CONTRIBUTING.md) et la [conception](../docs/hld.md)
- [Signaler une vulnérabilité](../SECURITY.md) en privé

Un *sosie* est un double parfait, d'après un valet de l'*Amphitryon* de Molière qui se retrouve face au sien. Licence MIT.
