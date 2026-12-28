# Security

## Report a vulnerability

Please report it in private: on GitHub, open the **Security** tab and choose [Report a vulnerability](https://github.com/monkilabs/sosie/security/advisories/new). Don't open a public issue for it.

These count as security problems:

- a real value that reaches the client: in a result, an error, a log or the MCP server's answers
- a write that gets through to the database or the API
- a connection string or a token that is printed, stored, or readable by the agent through Sosie

Show it on made-up data. Never send us a real value, a connection string or a customer's row.

We answer in the same private thread. Sosie is a small project, so please allow us a few days.

## Supported versions

Fixes go into the latest release. Sosie is before 1.0, so there are no older lines to patch.

## What Sosie doesn't protect against

It is no wall against an agent that hunts for secrets on the machine Sosie runs on. [Security](https://monkilabs.github.io/sosie/docs/security/) in the docs says what it does and doesn't do.
