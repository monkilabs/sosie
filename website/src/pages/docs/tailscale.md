---
layout: ../../layouts/Docs.astro
title: Over Tailscale
description: Run Sosie on a machine of its own and let agents reach only its port, over Tailscale - the access rule, a test that guards it, and what the setup does not cover.
lead: When an agent must not be able to reach the data at all, run Sosie on another machine and open one port to it.
---

On your own machine, an agent runs as your user and can read what you can, the connection string included. Here the
credentials are on a second machine, and the agent's machine can open one port on it:

| Machine | Holds | Can reach |
| --- | --- | --- |
| The agent's | Fakes | Sosie's machine, over Tailscale, on port 7674 only |
| Sosie's | The credentials, Sosie's store, `sosie.yml` | The database |

Sosie's address has no password, so the network has to say who reaches it. [Tailscale](https://tailscale.com) does: it
encrypts the traffic between your machines, and an access rule says which of them may open which port.

You need the agent on a machine that has no other way to the data: a VM, a container host or a cloud workspace. Your
own laptop, with the database's password on it, is not one.

## 1. Write the rule

In your [tailnet policy file](https://tailscale.com/docs/reference/syntax/policy-file), with your own login as the
owner of both tags:

```jsonc
{
  "tagOwners": {
    "tag:sosie": ["you@example.com"],
    "tag:agent": ["you@example.com"],
  },
  "grants": [
    // The only rule: agents reach Sosie, on its own port.
    { "src": ["tag:agent"], "dst": ["tag:sosie"], "ip": ["tcp:7674"] },
  ],
  "tests": [
    {
      "src": "tag:agent",
      "accept": ["tag:sosie:7674"],
      "deny": ["tag:sosie:22"],
    },
  ],
}
```

**Take out the rule that allows everything.** A new tailnet starts with one, from `*` to `*`, and
[rules only ever add access](https://tailscale.com/docs/features/access-control/grants/grants-explained): while it is
there, the one above limits nothing. Without it, your other machines reach each other only by rules of their own, so
write those first if you use Tailscale for anything else.

The `tests` are what tells you if it is still there: a policy that lets an agent reach port 22 on Sosie's machine is
refused when you save it.

## 2. Tag the machines

A [tag](https://tailscale.com/docs/features/tags) replaces the user a machine was signed in as, so tag machines that do
one job, not your laptop. With Tailscale installed on each:

```sh
# On Sosie's machine
sudo tailscale up --advertise-tags=tag:sosie

# On the agent's machine
sudo tailscale up --advertise-tags=tag:agent
```

## 3. Start Sosie on its Tailscale address

On Sosie's machine, `tailscale ip -4` prints the address. Give it to Sosie as `host`, and set the `port`, so the rule
goes on matching:

```yaml
# sosie.yml
host: 100.64.0.1
sources:
  app:
    upstream: ${APP_URL}
    port: 7674
```

```sh
# From a file, so the string stays out of shell history
export APP_URL="$(cat /etc/sosie/app-url)"
npx @sosie/cli
```

Sosie warns that the address has no password: the rule is what stands in for one. If Tailscale is not up yet, Sosie
stops with `EADDRNOTAVAIL`.

Each source has a port of its own. For a second one, on 7675, the rule becomes `"ip": ["tcp:7674-7675"]`.

**If Sosie's machine shares a network with others, close the port there too.** Linux answers for its Tailscale address
on every interface, so a machine next to it that adds a route gets answers without being in your tailnet, and no
Tailscale rule sees it. Drop what does not come through Tailscale:

```sh
sudo iptables -I INPUT ! -i tailscale0 -p tcp --dport 7674 -j DROP
```

That drops connections from Sosie's machine itself as well. Keep the rule where your firewall loads it from, or it is
gone after a restart.

## 4. Check it from the agent's machine

```sh
# Answers, with fakes
psql postgres://100.64.0.1:7674/app -c 'SELECT email FROM users LIMIT 3'

# Times out: no other port on Sosie's machine is open to it
nc -vz -w 5 100.64.0.1 22

# Must fail: the database itself, by its real address
nc -vz -w 5 db.internal 5432
```

The last one matters most. Tailscale's rule covers the way through Tailscale only: if the agent's machine is on the
database's network, or the database answers from the internet, close that way too, with a firewall or the database's own
allowlist. The same goes for Sosie's machine by its other addresses, if the two share a network.

## 5. Give the agent the address

The agent uses Sosie's address as it would use the database's: with `psql`, a driver, your app's own configuration, or a
Postgres MCP server.

`sosie mcp` and the Claude Code plugin do not work across machines. They find the Sosies running on their own machine,
and on the agent's they say that none is.

`sosie scan` compares with Sosie's store, so it runs on Sosie's machine. On the agent's it has nothing to compare with.
Bring the transcripts over and scan them there:

```sh
npx @sosie/cli scan ./transcripts
```

The rule above opens no way to copy them, so that needs a rule of its own, or another route.

## What this adds, and what it does not

The credentials, the store and `sosie.yml` are not on the agent's machine, so an agent hunting for secrets there does
not find them, and it cannot edit the file to let a field pass. If it can commit to the repository you start Sosie from,
review `sosie.yml` before you pull.

What stays the same:

- **Questions through filters.** Queries filter on the real data, so a deliberate sequence of them can still answer
  yes-or-no questions about it. [Security](../security/#what-it-does-not-protect-against) has the whole list.
- **No password.** Every machine with the agent tag can query the fakes, and every program on it.
- **Browsers.** On an address other than `127.0.0.1`, a web page can send requests to a REST or GraphQL source, with the
  credentials Sosie adds. Keep browsers off the agent's machine if you serve one.
- **Other ways in.** A key on the agent's machine that opens Sosie's machine by some other route undoes all of it.

## How this was tested

In December 2026, with Sosie 0.6.2 and Tailscale's client 1.106.8 on two isolated Linux networks: a Postgres source and
a REST source, each refusal above, the way round through a shared network, and the policy with and without the rule that
allows everything. The control server was [Headscale](https://github.com/juanfont/headscale) 0.29.9, an open-source one,
not Tailscale's own. What this page says of a new tailnet's policy, of saving one and of tags comes from Tailscale's
documentation.
