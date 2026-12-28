<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/sosie-logo-white.svg">
    <img alt="Sosie" src="../assets/sosie-logo-black.svg" height="56">
  </picture>
</h1>

[![npm version](https://img.shields.io/npm/v/@sosie/cli)](https://www.npmjs.com/package/@sosie/cli) [![CI](https://github.com/monkilabs/sosie/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/monkilabs/sosie/actions/workflows/ci.yml?query=branch%3Amain) [![Node version](https://img.shields.io/node/v/@sosie/cli)](https://nodejs.org/) [![License](https://img.shields.io/npm/l/@sosie/cli)](https://github.com/monkilabs/sosie/blob/main/LICENSE)

[English](../README.md) · [Español](README.es.md) · **Português (Brasil)** · [Français](README.fr.md) · [Deutsch](README.de.md) · [简体中文](README.zh-CN.md)

*Tradução do [README em inglês](../README.md), que é o que vale se houver diferença. Os documentos indicados nos links estão em inglês.*

**Seu agente de IA vê um dublê dos seus dados. Nunca os reais.**

![As linhas de uma consulta, duas vezes: como estão no banco de dados e como o agente as vê pelo Sosie. Kim Lindqvist é Isaac Homenick V nos dois pedidos.](../assets/sosie-double.png)

[Veja funcionando, em 45 segundos](https://monkilabs.github.io/sosie/#demo) (em inglês).

O Sosie é um proxy que roda na sua máquina. Você dá ao seu agente o endereço do Sosie em vez do endereço do seu banco de dados ou da sua API, e cada valor que ele lê volta como um valor falso realista. Em uma coluna e nas chaves estrangeiras que apontam para ela, o mesmo valor real sempre vira o mesmo valor falso, então os joins continuam funcionando, e o código escrito com os valores falsos roda nos dados reais.

Funciona com **PostgreSQL, MySQL, MongoDB, SQL Server, REST e GraphQL**. Ele só lê, e não envia nada para ninguém, nem para nós.

## Experimente

Você precisa do Node 24 ou 26. Rode isto no seu próprio terminal, não no do agente:

```sh
npx -y @sosie/cli
```

Aperte Enter na primeira pergunta, e de novo quando ele perguntar se pode baixar um Postgres pequeno (10 MB, uma única vez). O Sosie começa com uma loja de exemplo, não escreve nada na sua pasta e mostra uma consulta duas vezes:

```
  In the database:
    Kim Lindqvist        kim@lindqvist.example          shipped    2247.60
    Giulia Marchetti     giulia@marchetti.example       cancelled  189.00

  What your agent sees:
    Nathan Homenick DVM  alana_russel@example.org       shipped    5835.42
    Edmund Kunde         afton.halvorson90@example.org  cancelled  613.45
```

## Use com os seus próprios dados

**1. Inicie** com o mesmo comando, na pasta do seu projeto. Cole sua string de conexão quando ele pedir (a entrada fica oculta). O mais seguro é um usuário com acesso somente leitura. O Sosie nunca guarda a string: ele escreve um `sosie.yml` que se refere a ela por meio de uma variável, e esse arquivo pode ir para o repositório. Da próxima vez, cole a string de novo, ou defina a variável antes, sem deixá-la no histórico do shell:

```sh
read -rs APP_URL && export APP_URL
```

**2. Use o endereço que ele mostra** onde você usava o real: no seu agente, no seu app, nos testes ou no `psql`.

```sh
psql postgres://localhost:7674/app -c 'SELECT email, status FROM orders JOIN users ON users.id = user_id'
```

**3. Conecte seu assistente.** No Claude Code:

```sh
claude plugin marketplace add monkilabs/sosie
claude plugin install sosie@sosie
```

[Copilot, Cursor, Codex e qualquer cliente MCP](https://monkilabs.github.io/sosie/docs/mcp-and-scan/) também funcionam.

Prefere que o seu agente guie você? Cole isto nele. Ele nunca pede uma senha:

> Set up Sosie with me by following https://monkilabs.github.io/sosie/llms.txt

## Comandos

| Comando | O que faz |
| --- | --- |
| `sosie` | Inicia o Sosie. Na primeira vez, pergunta o que deve ler ou mostra o exemplo |
| `sosie init` | Só escreve o `sosie.yml` |
| `sosie mcp` | O servidor MCP que um assistente executa |
| `sosie scan <path>` | Procura em transcrições e logs valores reais que o Sosie trocou |

Use `npx @sosie/cli` no lugar de `sosie`, ou instale uma vez com `npm i -g @sosie/cli`.

## Configurações

Há um único arquivo, o `sosie.yml`. Ele diz o que o Sosie lê e quais campos continuam reais. Seu código precisa disso para qualquer valor que compara, como `status = 'paid'`:

```yaml
pass:
  - orders.status

sources:
  app:
    upstream: ${APP_URL}
```

Um segundo banco de dados ou uma API também vai em `sources`. Uma pessoa tem os mesmos valores falsos em todas as fontes. [Todas as configurações](https://monkilabs.github.io/sosie/docs/configuration/).

## O que ele lê

[PostgreSQL](https://monkilabs.github.io/sosie/docs/postgres/) 15 a 18, [MySQL](https://monkilabs.github.io/sosie/docs/mysql/) 8.4 e 9, [MongoDB](https://monkilabs.github.io/sosie/docs/mongodb/) 6.0 a 8.0, [SQL Server](https://monkilabs.github.io/sosie/docs/sqlserver/) 2019 a 2025, e APIs [REST](https://monkilabs.github.io/sosie/docs/rest/) e [GraphQL](https://monkilabs.github.io/sosie/docs/graphql/). Cada página mostra como criar um usuário com acesso somente leitura.

## É bom saber

- **Um valor falso encontra sua linha de novo.** `WHERE email = 'van29@example.com'` lê a linha real por trás daquele valor falso. Em uma tabela grande, duas pessoas podem ter o mesmo primeiro nome falso, e aí você encontra uma delas.
- **Depois de uma migração, inicie o Sosie de novo.** Ele lê as tabelas uma única vez, ao iniciar.
- **A ordem e os intervalos seguem os valores reais,** então uma lista ordenada de valores falsos parece fora de ordem.
- **`LIKE '%van%'` não encontra valores falsos,** porque filtra os valores reais.
- **O que uma consulta calcula também é um valor falso,** como `sum(total)`. Só `count(…)` é real.
- **O JSON que uma consulta monta é trocado à parte.** Um `id` dentro de `json_agg(…)` aponta para outra pessoa que não a da coluna `id`. Selecione as colunas em vez disso.
- **Gravações e `EXPLAIN` são recusados.** Um plano de consulta mostraria valores reais.

## Do que ele não protege

- **De um agente que se propõe a adivinhar.** Os filtros rodam nos dados reais, então muitas consultas de sim ou não podem revelar um valor.
- **De um agente na mesma máquina que sai procurando.** Ele pode ler o que você pode, inclusive suas credenciais. Contra isso, [rode o Sosie em outra máquina](https://monkilabs.github.io/sosie/docs/security/#where-to-run-it).
- **Do que nunca passou pelo Sosie,** como um log com nomes reais.
- **De booleanos e rótulos de enum,** como um papel de usuário. Eles só são embaralhados entre si, então alguns voltam como são.
- **Do que alguém escreveu na estrutura,** como um nome no comentário de uma coluna. Os nomes de tabelas e colunas ficam como são.

[Segurança](https://monkilabs.github.io/sosie/docs/security/) explica mais, e diz o que o Sosie guarda na sua máquina.

## Mais

- [Primeiros passos](https://monkilabs.github.io/sosie/docs/), [como os valores falsos são criados](https://monkilabs.github.io/sosie/docs/how-it-works/) e [como o Sosie se compara a outras ferramentas](https://monkilabs.github.io/sosie/docs/comparison/)
- [Como contribuir](../CONTRIBUTING.md) e o [design do sistema](../docs/hld.md)
- [Relate uma vulnerabilidade](../SECURITY.md) de forma privada

*Sosie* é "sósia" em francês, por causa de um criado do *Anfitrião* de Molière que dá de cara com o seu duplo perfeito. Licença MIT.
