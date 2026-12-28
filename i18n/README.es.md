<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/sosie-logo-white.svg">
    <img alt="Sosie" src="../assets/sosie-logo-black.svg" height="56">
  </picture>
</h1>

[![npm version](https://img.shields.io/npm/v/@sosie/cli)](https://www.npmjs.com/package/@sosie/cli) [![CI](https://github.com/monkilabs/sosie/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/monkilabs/sosie/actions/workflows/ci.yml?query=branch%3Amain) [![Node version](https://img.shields.io/node/v/@sosie/cli)](https://nodejs.org/) [![License](https://img.shields.io/npm/l/@sosie/cli)](https://github.com/monkilabs/sosie/blob/main/LICENSE)

[English](../README.md) · **Español** · [Português (Brasil)](README.pt-BR.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [简体中文](README.zh-CN.md)

*Traducción del [README en inglés](../README.md), que es el que vale si no coinciden. Los documentos que enlaza están en inglés.*

**Tu agente de IA ve un doble de tus datos. Nunca los reales.**

![Las filas de una consulta, dos veces: como están en la base de datos y como las ve el agente a través de Sosie. Kim Lindqvist es Isaac Homenick V en los dos pedidos.](../assets/sosie-double.png)

[Míralo en marcha, en 45 segundos](https://monkilabs.github.io/sosie/#demo) (en inglés).

Sosie es un proxy que se ejecuta en tu máquina. Le das a tu agente la dirección de Sosie en lugar de la de tu base de datos o tu API, y cada valor que lee vuelve convertido en un valor falso realista. En una columna y en las claves foráneas que apuntan a ella, el mismo valor real siempre da el mismo valor falso, así que los joins siguen funcionando y el código escrito con los valores falsos funciona con los datos reales.

Funciona con **PostgreSQL, MySQL, MongoDB, SQL Server, REST y GraphQL**. Solo lee, y no envía nada a nadie, ni siquiera a nosotros.

## Pruébalo

Necesitas Node 24 o 26. Ejecuta esto en tu propia terminal, no en la de tu agente:

```sh
npx -y @sosie/cli
```

Pulsa Intro en la primera pregunta, y otra vez cuando pregunte si puede descargar un Postgres pequeño (10 MB, una sola vez). Sosie arranca con una tienda de ejemplo, no escribe nada en tu carpeta y muestra una consulta dos veces:

```
  In the database:
    Kim Lindqvist        kim@lindqvist.example          shipped    2247.60
    Giulia Marchetti     giulia@marchetti.example       cancelled  189.00

  What your agent sees:
    Nathan Homenick DVM  alana_russel@example.org       shipped    5835.42
    Edmund Kunde         afton.halvorson90@example.org  cancelled  613.45
```

## Úsalo con tus propios datos

**1. Arráncalo** con el mismo comando, en la carpeta de tu proyecto. Pega tu cadena de conexión cuando te la pida (la entrada está oculta). Lo más seguro es un usuario de solo lectura. Sosie nunca guarda la cadena: escribe un `sosie.yml` que hace referencia a ella mediante una variable, y ese archivo lo puedes subir al repositorio. La próxima vez, pega la cadena de nuevo, o define antes la variable sin dejarla en el historial de tu shell:

```sh
read -rs APP_URL && export APP_URL
```

**2. Usa la dirección que muestra** donde usabas la real: en tu agente, tu aplicación, sus pruebas o `psql`.

```sh
psql postgres://localhost:7674/app -c 'SELECT email, status FROM orders JOIN users ON users.id = user_id'
```

**3. Conecta tu asistente.** En Claude Code:

```sh
claude plugin marketplace add monkilabs/sosie
claude plugin install sosie@sosie
```

[Copilot, Cursor, Codex y cualquier cliente MCP](https://monkilabs.github.io/sosie/docs/mcp-and-scan/) también funcionan.

¿Prefieres que te guíe tu agente? Pégale esto. Nunca te pide una contraseña:

> Set up Sosie with me by following https://monkilabs.github.io/sosie/llms.txt

## Comandos

| Comando | Qué hace |
| --- | --- |
| `sosie` | Arranca Sosie. La primera vez pregunta qué debe leer, o te enseña el ejemplo |
| `sosie init` | Solo escribe `sosie.yml` |
| `sosie mcp` | El servidor MCP que ejecuta un asistente |
| `sosie scan <path>` | Busca en transcripciones y logs valores reales que Sosie ha sustituido |

Pon `npx @sosie/cli` en lugar de `sosie`, o instálalo una vez con `npm i -g @sosie/cli`.

## Ajustes

Hay un solo archivo, `sosie.yml`. Indica qué lee Sosie y qué campos siguen siendo reales. Tu código necesita esto último para cualquier valor con el que compare, como `status = 'paid'`:

```yaml
pass:
  - orders.status

sources:
  app:
    upstream: ${APP_URL}
```

Una segunda base de datos o una API también va en `sources`. Una persona tiene los mismos valores falsos en todas las fuentes. [Todos los ajustes](https://monkilabs.github.io/sosie/docs/configuration/).

## Qué lee

[PostgreSQL](https://monkilabs.github.io/sosie/docs/postgres/) 15 a 18, [MySQL](https://monkilabs.github.io/sosie/docs/mysql/) 8.4 y 9, [MongoDB](https://monkilabs.github.io/sosie/docs/mongodb/) 6.0 a 8.0, [SQL Server](https://monkilabs.github.io/sosie/docs/sqlserver/) 2019 a 2025, y las API [REST](https://monkilabs.github.io/sosie/docs/rest/) y [GraphQL](https://monkilabs.github.io/sosie/docs/graphql/). Cada página explica cómo crear un usuario de solo lectura.

## Conviene saber

- **Un valor falso vuelve a encontrar su fila.** `WHERE email = 'van29@example.com'` lee la fila real que hay detrás de ese valor falso. En una tabla grande, dos personas pueden compartir un nombre de pila falso, y entonces encuentras a una de ellas.
- **Después de una migración, vuelve a arrancar Sosie.** Lee las tablas una sola vez, al arrancar.
- **El orden y los rangos siguen los valores reales,** así que una lista ordenada de valores falsos parece desordenada.
- **`LIKE '%van%'` no encuentra valores falsos,** porque filtra los reales.
- **Lo que calcula una consulta también es un valor falso,** como `sum(total)`. Solo `count(…)` es real.
- **El JSON que construye una consulta se falsea por separado.** Un `id` dentro de `json_agg(…)` apunta a una persona distinta de la que indica la columna `id`. Selecciona las columnas en su lugar.
- **Las escrituras y `EXPLAIN` se rechazan.** Un plan de consulta mostraría valores reales.

## De qué no protege

- **De un agente que se propone adivinar.** Los filtros se aplican a los datos reales, así que con muchas consultas de sí o no se puede deducir un valor.
- **De un agente en la misma máquina que se pone a buscar.** Puede leer lo mismo que tú, incluidas tus credenciales. Contra eso, [ejecuta Sosie en otra máquina](https://monkilabs.github.io/sosie/docs/security/#where-to-run-it).
- **De lo que nunca pasó por Sosie,** como un archivo de log con nombres reales.
- **De los booleanos y las etiquetas de un enum,** como un rol. Solo se barajan entre sí, así que algunos vuelven tal cual.
- **De lo que alguien escribió en la estructura,** como un nombre en el comentario de una columna. Los nombres de tablas y columnas se quedan como están.

[Seguridad](https://monkilabs.github.io/sosie/docs/security/) explica más, y dice qué guarda Sosie en tu máquina.

## Más

- [Primeros pasos](https://monkilabs.github.io/sosie/docs/), [cómo se crean los valores falsos](https://monkilabs.github.io/sosie/docs/how-it-works/) y [en qué se diferencia Sosie de otras herramientas](https://monkilabs.github.io/sosie/docs/comparison/)
- [Contribuir](../CONTRIBUTING.md) y el [diseño](../docs/hld.md)
- [Avisar de una vulnerabilidad](../SECURITY.md) en privado

*Sosie* es «sosia» en francés, por un criado del *Anfitrión* de Molière que se encuentra con su doble exacto. Licencia MIT.
