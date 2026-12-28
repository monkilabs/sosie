<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/sosie-logo-white.svg">
    <img alt="Sosie" src="../assets/sosie-logo-black.svg" height="56">
  </picture>
</h1>

[![npm version](https://img.shields.io/npm/v/@sosie/cli)](https://www.npmjs.com/package/@sosie/cli) [![CI](https://github.com/monkilabs/sosie/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/monkilabs/sosie/actions/workflows/ci.yml?query=branch%3Amain) [![Node version](https://img.shields.io/node/v/@sosie/cli)](https://nodejs.org/) [![License](https://img.shields.io/npm/l/@sosie/cli)](https://github.com/monkilabs/sosie/blob/main/LICENSE)

[English](../README.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md) · [Français](README.fr.md) · **Deutsch** · [简体中文](README.zh-CN.md)

*Übersetzung des [englischen READMEs](../README.md), das im Zweifel gilt. Die verlinkten Dokumente sind auf Englisch.*

**Dein KI-Agent sieht ein Double deiner Daten. Nie die echten.**

![Die Zeilen einer Abfrage, zweimal: wie sie in der Datenbank stehen und wie der Agent sie durch Sosie sieht. Kim Lindqvist ist in beiden Bestellungen Isaac Homenick V.](../assets/sosie-double.png)

[Sieh es dir in 45 Sekunden an](https://monkilabs.github.io/sosie/#demo) (auf Englisch).

Sosie ist ein Proxy, der auf deinem Rechner läuft. Du gibst deinem Agenten die Adresse von Sosie statt der deiner Datenbank oder API, und jeder Wert, den er liest, kommt als realistischer Fake-Wert zurück. In einer Spalte und den Fremdschlüsseln, die auf sie zeigen, ergibt derselbe echte Wert immer denselben Fake-Wert. Joins funktionieren also weiter, und Code, der mit den Fake-Werten geschrieben wurde, läuft mit den echten Daten.

Es funktioniert mit **PostgreSQL, MySQL, MongoDB, SQL Server, REST und GraphQL**. Es liest nur und schickt niemandem etwas, auch uns nicht.

## Probier es aus

Du brauchst Node 24 oder 26. Führ das in deinem eigenen Terminal aus, nicht in dem deines Agenten:

```sh
npx -y @sosie/cli
```

Drück bei der ersten Frage Enter und noch einmal, wenn es ein kleines Postgres herunterladen will (10 MB, einmalig). Sosie startet mit einem Beispiel-Shop, schreibt nichts in deinen Ordner und zeigt eine Abfrage zweimal:

```
  In the database:
    Kim Lindqvist        kim@lindqvist.example          shipped    2247.60
    Giulia Marchetti     giulia@marchetti.example       cancelled  189.00

  What your agent sees:
    Nathan Homenick DVM  alana_russel@example.org       shipped    5835.42
    Edmund Kunde         afton.halvorson90@example.org  cancelled  613.45
```

## Verwende es mit deinen eigenen Daten

**1. Starte es** mit demselben Befehl im Ordner deines Projekts. Füg deinen Verbindungsstring bei der verdeckten Eingabe ein. Am sichersten ist ein Zugang, der nur lesen darf. Sosie speichert den String nie: Es schreibt eine `sosie.yml`, in der dafür eine Variable steht, und diese Datei kannst du committen. Beim nächsten Mal fügst du den String wieder ein, oder du setzt vorher die Variable, ohne dass er im Verlauf deiner Shell landet:

```sh
read -rs APP_URL && export APP_URL
```

**2. Verwende die Adresse, die es ausgibt,** überall dort, wo du die echte verwendet hast: in deinem Agenten, deiner App, ihren Tests oder `psql`.

```sh
psql postgres://localhost:7674/app -c 'SELECT email, status FROM orders JOIN users ON users.id = user_id'
```

**3. Verbinde deinen Assistenten.** In Claude Code:

```sh
claude plugin marketplace add monkilabs/sosie
claude plugin install sosie@sosie
```

[Copilot, Cursor, Codex und jeder MCP-Client](https://monkilabs.github.io/sosie/docs/mcp-and-scan/) funktionieren auch.

Soll dich lieber dein Agent anleiten? Füg ihm das ein. Er fragt nie nach einem Passwort:

> Set up Sosie with me by following https://monkilabs.github.io/sosie/llms.txt

## Befehle

| Befehl | Was er tut |
| --- | --- |
| `sosie` | Startet Sosie. Beim ersten Mal fragt es, was es lesen soll, oder zeigt dir das Beispiel |
| `sosie init` | Schreibt nur die `sosie.yml` |
| `sosie mcp` | Der MCP-Server, den ein Assistent ausführt |
| `sosie scan <path>` | Durchsucht Transkripte und Logs nach echten Werten, die Sosie ersetzt hat |

Schreib `npx @sosie/cli` statt `sosie`, oder installiere es einmal mit `npm i -g @sosie/cli`.

## Einstellungen

Es gibt eine einzige Datei, `sosie.yml`. Darin steht, was Sosie liest und welche Felder echt bleiben. Dein Code braucht das bei jedem Wert, den er vergleicht, etwa `status = 'paid'`:

```yaml
pass:
  - orders.status

sources:
  app:
    upstream: ${APP_URL}
```

Eine zweite Datenbank oder eine API gehört auch unter `sources`. Eine Person hat in jeder Quelle dieselben Fake-Werte. [Alle Einstellungen](https://monkilabs.github.io/sosie/docs/configuration/).

## Was es liest

[PostgreSQL](https://monkilabs.github.io/sosie/docs/postgres/) 15 bis 18, [MySQL](https://monkilabs.github.io/sosie/docs/mysql/) 8.4 und 9, [MongoDB](https://monkilabs.github.io/sosie/docs/mongodb/) 6.0 bis 8.0, [SQL Server](https://monkilabs.github.io/sosie/docs/sqlserver/) 2019 bis 2025 sowie [REST](https://monkilabs.github.io/sosie/docs/rest/)- und [GraphQL](https://monkilabs.github.io/sosie/docs/graphql/)-APIs. Jede Seite zeigt, wie du einen Zugang anlegst, der nur lesen darf.

## Gut zu wissen

- **Ein Fake-Wert findet seine Zeile wieder.** `WHERE email = 'van29@example.com'` liest die echte Zeile hinter diesem Fake-Wert. In einer großen Tabelle können zwei Personen denselben Fake-Vornamen haben, dann findest du eine von ihnen.
- **Starte Sosie nach einer Migration neu.** Es liest die Tabellen nur einmal, beim Start.
- **Reihenfolge und Bereiche richten sich nach den echten Werten,** deshalb sieht eine sortierte Liste von Fake-Werten unsortiert aus.
- **`LIKE '%van%'` findet keine Fake-Werte,** weil es die echten filtert.
- **Was eine Abfrage berechnet, ist auch ein Fake-Wert,** etwa `sum(total)`. Nur `count(…)` ist echt.
- **JSON, das eine Abfrage zusammenbaut, wird für sich ersetzt.** Eine `id` in `json_agg(…)` zeigt auf jemand anderen als die Spalte `id`. Frag stattdessen die Spalten ab.
- **Schreibzugriffe und `EXPLAIN` werden abgelehnt.** Ein Abfrageplan würde echte Werte zeigen.

## Wovor es nicht schützt

- **Vor einem Agenten, der es aufs Raten anlegt.** Filter laufen auf den echten Daten, mit vielen Ja-Nein-Abfragen lässt sich also ein Wert herausfinden.
- **Vor einem Agenten auf demselben Rechner, der gezielt sucht.** Er kann lesen, was du lesen kannst, auch deine Zugangsdaten. Dagegen hilft es, [Sosie auf einem anderen Rechner laufen zu lassen](https://monkilabs.github.io/sosie/docs/security/#where-to-run-it).
- **Vor dem, was nie durch Sosie lief,** etwa einer Logdatei mit echten Namen.
- **Vor der Preisgabe von Booleans und Enum-Werten,** etwa einer Rolle. Sie werden nur untereinander vertauscht, manche kommen also unverändert zurück.
- **Vor dem, was jemand in die Struktur geschrieben hat,** etwa einem Namen im Kommentar einer Spalte. Tabellen- und Spaltennamen bleiben, wie sie sind.

[Sicherheit](https://monkilabs.github.io/sosie/docs/security/) erklärt mehr und sagt, was Sosie auf deinem Rechner speichert.

## Mehr

- [Erste Schritte](https://monkilabs.github.io/sosie/docs/), [wie die Fake-Werte entstehen](https://monkilabs.github.io/sosie/docs/how-it-works/) und [Sosie im Vergleich mit anderen Werkzeugen](https://monkilabs.github.io/sosie/docs/comparison/)
- [Mitmachen](../CONTRIBUTING.md) und das [Systemdesign](../docs/hld.md)
- [Eine Sicherheitslücke melden](../SECURITY.md), vertraulich

*Sosie* ist französisch für „Doppelgänger“, nach einem Diener in Molières *Amphitryon*, der seinem eigenen Ebenbild begegnet. MIT-Lizenz.
