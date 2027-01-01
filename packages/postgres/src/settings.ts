/** A transaction an agent leaves open holds locks on the database: it ends after five idle minutes. */
export const IDLE_IN_TRANSACTION = 300_000

/** What each session upstream runs with: a setting's name, and its value as Postgres shows it. */
export function settings(statementTimeout: number): Map<string, string> {
  return new Map([
    ['default_transaction_read_only', 'on'],
    ['statement_timeout', String(statementTimeout)],
    ['idle_in_transaction_session_timeout', String(IDLE_IN_TRANSACTION)],
    ['DateStyle', 'ISO, MDY'],
    ['IntervalStyle', 'postgres'],
    ['bytea_output', 'hex'],
    // How Postgres reads a statement's text: Sosie's parser reads it the same way.
    ['standard_conforming_strings', 'on'],
    ['client_encoding', 'UTF8'],
  ])
}

/** What a client's statement does to a setting of its session: gives it a value, or takes back its own; without a name, all of them. */
export interface Change {
  name?: string
  /** SET LOCAL to the client's value, as SQL. */
  sql?: string
}

/**
 * Sosie's settings for a session that did not start with them: a pooler between may drop what a client asks for at
 * start-up. They are then set in each transaction, with SET LOCAL. A plain SET would not do. A client could reset it,
 * and a pooler that hands a connection out per transaction would run the next one without it, and some other
 * program's with it: an app would find its own connection read-only.
 */
export class LocalSettings {
  readonly #own: Map<string, { shown: string; sql: string }>
  /** What the client set itself, within what the guard allows. */
  readonly #clients = new Map<string, string>()

  constructor(statementTimeout: number) {
    this.#own = new Map(
      [...settings(statementTimeout)].map(([name, shown]) => [
        name.toLowerCase(),
        { shown, sql: `SET LOCAL ${name === 'default_transaction_read_only' ? 'transaction_read_only' : name} = '${shown}'` },
      ]),
    )
  }

  /** What to run before anything else in a transaction. */
  statements(): string[] {
    return [...this.#own].map(([name, { sql }]) => this.#clients.get(name) ?? sql)
  }

  /** A statement of the client's that changed a setting went through: the next transactions start with its value. */
  changed({ name, sql }: Change): void {
    if (name === undefined) this.#clients.clear()
    else if (sql === undefined) this.#clients.delete(name)
    else if (this.#own.has(name)) this.#clients.set(name, sql)
  }

  /** A setting Postgres reports, as the client's own statements find it: Postgres tells the session's value. */
  reported(name: string, value: string): string {
    const own = this.#own.get(name.toLowerCase())
    return own && !this.#clients.has(name.toLowerCase()) ? own.shown : value
  }
}
