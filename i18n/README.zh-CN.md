<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/sosie-logo-white.svg">
    <img alt="Sosie" src="../assets/sosie-logo-black.svg" height="56">
  </picture>
</h1>

[![npm version](https://img.shields.io/npm/v/@sosie/cli)](https://www.npmjs.com/package/@sosie/cli) [![CI](https://github.com/monkilabs/sosie/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/monkilabs/sosie/actions/workflows/ci.yml?query=branch%3Amain) [![Node version](https://img.shields.io/node/v/@sosie/cli)](https://nodejs.org/) [![License](https://img.shields.io/npm/l/@sosie/cli)](https://github.com/monkilabs/sosie/blob/main/LICENSE)

[English](../README.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · **简体中文**

*本文译自[英文版 README](../README.md)，如有出入，以英文版为准。文中链接的文档均为英文。*

**你的 AI 智能体看到的是数据的替身，而绝不是真实数据。**

![同一个查询的结果，展示两次：数据库中的原样，以及智能体通过 Sosie 看到的样子。Kim Lindqvist 在两个订单里都是 Isaac Homenick V。](../assets/sosie-double.png)

[用 45 秒看看它的实际运行](https://monkilabs.github.io/sosie/#demo)（英文）。

Sosie 是运行在你本机上的代理。你把 Sosie 的地址交给智能体，代替数据库或 API 的地址，它读到的每个值都会变成逼真的假值。在同一列以及指向它的外键中，同一个真实值始终对应同一个假值，因此 join 照常工作，针对假值写的代码也能在真实数据上运行。

支持 **PostgreSQL、MySQL、MongoDB、SQL Server、REST 和 GraphQL**。它只读取数据，不向任何人发送任何内容，包括我们。

## 试一试

你需要 Node 24 或 26。请在你自己的终端里运行，而不是智能体的终端：

```sh
npx -y @sosie/cli
```

在第一个提示处按回车，等它询问是否下载一个小型 Postgres（10 MB，仅一次）时再按一次。Sosie 会用一个示例商店启动，不在你的文件夹里写入任何内容，并把同一个查询展示两次：

```
  In the database:
    Kim Lindqvist        kim@lindqvist.example          shipped    2247.60
    Giulia Marchetti     giulia@marchetti.example       cancelled  189.00

  What your agent sees:
    Nathan Homenick DVM  alana_russel@example.org       shipped    5835.42
    Edmund Kunde         afton.halvorson90@example.org  cancelled  613.45
```

## 用在你自己的数据上

**1. 启动它：** 在项目文件夹里运行同一条命令，在隐藏输入的提示处粘贴你的连接字符串。使用只读账号最安全。Sosie 从不保存这个字符串：它会写出一个 `sosie.yml`，其中用变量名代替该字符串，这个文件可以提交到仓库。下次再粘贴一次即可，或者先设置好变量，同时避免它留在 shell 历史记录里：

```sh
read -rs APP_URL && export APP_URL
```

**2. 使用它显示的地址，** 替换原来使用真实地址的地方：智能体、应用、应用的测试，或者 `psql`。

```sh
psql postgres://localhost:7674/app -c 'SELECT email, status FROM orders JOIN users ON users.id = user_id'
```

**3. 连接你的助手。** 在 Claude Code 中：

```sh
claude plugin marketplace add monkilabs/sosie
claude plugin install sosie@sosie
```

[Copilot、Cursor、Codex 以及任何 MCP 客户端](https://monkilabs.github.io/sosie/docs/mcp-and-scan/)同样适用。

更想让智能体来引导你？把下面这句话粘贴给它。它绝不会向你索要密码：

> Set up Sosie with me by following https://monkilabs.github.io/sosie/llms.txt

## 命令

| 命令 | 作用 |
| --- | --- |
| `sosie` | 启动 Sosie。第一次运行时，它会询问要读取什么，或者展示示例 |
| `sosie init` | 只写出 `sosie.yml` |
| `sosie mcp` | 供助手运行的 MCP 服务器 |
| `sosie scan <path>` | 在对话记录和日志中查找被 Sosie 替换过的真实值 |

用 `npx @sosie/cli` 代替 `sosie`，或者用 `npm i -g @sosie/cli` 安装一次。

## 设置

只有一个文件：`sosie.yml`。它写明 Sosie 读取什么，以及哪些字段保持真实。凡是代码要拿来比较的值都需要这样设置，例如 `status = 'paid'`：

```yaml
pass:
  - orders.status

sources:
  app:
    upstream: ${APP_URL}
```

第二个数据库或 API 同样写在 `sources` 下。同一个人在所有数据源中对应的假值都相同。[全部设置](https://monkilabs.github.io/sosie/docs/configuration/)。

## 它能读取什么

[PostgreSQL](https://monkilabs.github.io/sosie/docs/postgres/) 15 至 18、[MySQL](https://monkilabs.github.io/sosie/docs/mysql/) 8.4 和 9、[MongoDB](https://monkilabs.github.io/sosie/docs/mongodb/) 6.0 至 8.0、[SQL Server](https://monkilabs.github.io/sosie/docs/sqlserver/) 2019 至 2025，以及 [REST](https://monkilabs.github.io/sosie/docs/rest/) 和 [GraphQL](https://monkilabs.github.io/sosie/docs/graphql/) API。每个页面都说明了如何创建只读账号。

## 值得了解

- **假值能找回它对应的行。** `WHERE email = 'van29@example.com'` 读取的是这个假值背后的真实行。在大表中，两个人的名（first name）可能共用同一个假值，这时你只会找到其中一个。
- **数据库迁移之后，请重新启动 Sosie。** 它只在启动时读取一次表结构。
- **排序和范围依据真实值，** 所以排好序的假值列表看起来是乱的。
- **`LIKE '%van%'` 找不到假值，** 因为它筛选的是真实值。
- **查询计算出来的结果也是假的，** 例如 `sum(total)`。只有 `count(…)` 是真的。
- **查询拼出来的 JSON 会单独替换。** `json_agg(…)` 里的 `id` 指向的人与 `id` 列不同。请改为直接查询各列。
- **拒绝写入和 `EXPLAIN`。** 查询计划会暴露真实值。

## 它不能防范什么

- **存心猜测的智能体。** 筛选条件作用于真实数据，因此大量“是或否”的查询可以推断出某个值。
- **在同一台机器上到处翻找的智能体。** 你能读的它都能读，包括你的凭据。要防范这一点，请[在另一台主机上运行 Sosie](https://monkilabs.github.io/sosie/docs/security/#where-to-run-it)。
- **从未经过 Sosie 的内容，** 例如含有真实姓名的日志文件。
- **布尔值和枚举标签，** 例如角色。它们只在彼此之间打乱，所以有些会原样返回。
- **有人写进结构里的内容，** 例如列注释中的姓名。表名和列名保持原样。

[安全](https://monkilabs.github.io/sosie/docs/security/)页面有更多说明，并列出 Sosie 在你机器上保存了什么。

## 更多

- [入门](https://monkilabs.github.io/sosie/docs/)、[假值是如何生成的](https://monkilabs.github.io/sosie/docs/how-it-works/)，以及 [Sosie 与其他工具的比较](https://monkilabs.github.io/sosie/docs/comparison/)
- [参与贡献](../CONTRIBUTING.md)和[设计文档](../docs/hld.md)
- 私下[报告安全漏洞](../SECURITY.md)

*Sosie* 在法语里意为“长得一模一样的人”，出自莫里哀《安菲特律翁》中一个遇见自己替身的仆人。采用 MIT 许可。
