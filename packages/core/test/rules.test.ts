import { describe, expect, it } from 'vitest'
import { loadRules, rulesFor, RulesError, suggest, unheldRules } from '../src/rules.js'
import { schema } from '../../../test/memory-source/fixtures.js'

const problems = (text: string) => {
  try {
    loadRules(text, schema)
  } catch (error) {
    expect(error).toBeInstanceOf(RulesError)
    return (error as RulesError).problems
  }
  throw new Error('expected problems')
}

describe('sosie.yml', () => {
  it('is optional: empty means every value is faked', () => {
    const rules = loadRules('', schema)
    expect(rules.pass.size).toBe(0)
    expect(rules.format.size).toBe(0)
  })

  it('lists fields that pass, and whole entities with .*', () => {
    const rules = loadRules('pass:\n  - orders.status\n  - countries.*\nformat:\n  users.account: iban\n', schema)
    expect([...rules.pass].sort()).toEqual(['countries.code', 'countries.name', 'orders.status'])
    expect(rules.format.get('users.account')).toBe('iban')
  })

  it('tells a YAML error by its first line, ended as a sentence', () => {
    expect(problems('pass: [\n')).toEqual(['sosie.yml: Flow sequence in block collection must be sufficiently indented and end with a ] at line 2, column 1.'])
  })

  it('names a typo and suggests the field meant', () => {
    expect(problems('pass:\n  - users.emial\n')).toEqual(['sosie.yml: users.emial is not a field. Did you mean users.email?'])
    expect(problems('pass:\n  - user.email\n')).toEqual(['sosie.yml: user is not a table. Did you mean users?'])
    expect(problems('passes:\n  - users.email\n')).toEqual(['sosie.yml: passes is not a key. Did you mean pass? Keys: pass, format, references.'])
    expect(problems('format:\n  users.account: ibna\n')[0]).toMatch(/^sosie\.yml: ibna is not a format\. Did you mean iban\?/)
  })

  it('reports every problem at once', () => {
    expect(problems('pass:\n  - users.emial\n  - orderz.*\nformat:\n  users.nme: email\n')).toHaveLength(3)
  })

  it('refuses a foreign key that passes while its key is faked', () => {
    expect(problems('pass:\n  - orders.user_id\n')).toEqual([
      'sosie.yml: orders.user_id passes but users.id, whose values it shares, does not. List both or neither.',
    ])
    expect(loadRules('pass:\n  - orders.user_id\n  - users.id\n', schema).pass.size).toBe(2)
  })

  it('explains a malformed file', () => {
    expect(problems('pass: orders.status\n')[0]).toMatch(/pass is a list of fields/)
    expect(problems('- a\n- b\n')[0]).toMatch(/expected the keys pass, format and references/)
    expect(problems('pass: [\n')[0]).toMatch(/^sosie\.yml: /)
  })

  it('for a source that learns its fields, keeps the ones not met yet, with a warning', () => {
    const rules = loadRules('pass:\n  - order.status\n  - user.*\nformat:\n  user.handle: username\n', { entities: [] }, 'sosie.yml', { learns: true })
    expect([...rules.pass]).toEqual(['order.status', 'user.*'])
    expect(rules.format.get('user.handle')).toBe('username')
    expect(rules.warnings).toHaveLength(3)
    expect(rules.warnings[0]).toBe('sosie.yml: order is not known yet: it applies once Sosie meets it.')
    expect(problems('format:\n  user.handle: usrname\n')[0]).toMatch(/usrname is not a format/)
  })

  it('refuses, even for a source that learns its fields, a rule for what names no entity or is Sosie’s own', () => {
    for (const id of ['*.*', '*.error', '$path', '$query.value', '$key']) {
      expect(() => loadRules(`pass:\n  - "${id}"\n`, { entities: [] }, 'sosie.yml', { learns: true }), id).toThrow(/names no entity/)
    }
    expect(() => loadRules('pass:\n  - users\n', { entities: [] })).toThrow(/users is not a table/)
  })

  it('suggests only near misses', () => {
    expect(suggest('emial', ['email', 'name'])).toBe('email')
    expect(suggest('zzzzzz', ['email', 'name'])).toBeUndefined()
  })
})

describe('references in sosie.yml', () => {
  const wrong = (rules: string) => problems(`references:\n${rules.split('\n').map((line) => `  ${line}`).join('\n')}\n`)

  it('name the field whose values another holds, or what is at a path of a json field', () => {
    const rules = loadRules('references:\n  orders.contact_email: users.email\n  users.profile.work[].owner: users.name\nformat:\n  users.profile.nickname: username\n', schema)
    expect([...rules.references]).toEqual([['orders.contact_email', 'users.email']])
    expect([...rules.paths]).toEqual([
      ['users.profile.nickname', { format: 'username' }],
      ['users.profile.work.owner', { references: 'users.name' }],
    ])
  })

  it('link two places inside json fields, and refuse a circle of them', () => {
    const rules = loadRules('references:\n  users.profile.links.site: users.profile.work[].url\n', schema)
    // The one referenced is then faked under its own id as well, by a rule that references itself.
    expect([...rules.paths]).toEqual([
      ['users.profile.links.site', { references: 'users.profile.work.url' }],
      ['users.profile.work.url', { references: 'users.profile.work.url' }],
    ])
    expect(wrong('users.profile.a: users.profile.a')).toEqual(['sosie.yml: users.profile.a references users.profile.a, which is the same place.'])
    expect(wrong('users.profile.a: users.profile.b\nusers.profile.b: users.profile.a')[0]).toBe('sosie.yml: users.profile.a references users.profile.b, which references it in turn.')
    expect(problems('format:\n  users.profile.a: city\nreferences:\n  users.profile.a: users.name\n')).toEqual([
      'sosie.yml: users.profile.a references users.name and has a format: its fakes are those of users.name. Leave the format out.',
    ])
  })

  it('tell a field that is none, on either side, with the one meant', () => {
    expect(wrong('orders.contact_emial: users.email')).toEqual(['sosie.yml: orders.contact_emial is not a field. Did you mean orders.contact_email?'])
    expect(wrong('orders.contact_email: users.emial')).toEqual(['sosie.yml: orders.contact_email references users.emial: users.emial is not a field. Did you mean users.email?'])
    expect(wrong('orders.contact_email: users.profile.email')).toEqual([
      'sosie.yml: orders.contact_email references users.profile.email, which is inside a json field. Turn the two around: let users.profile.email reference orders.contact_email.',
    ])
    expect(wrong('orders.contact_email: [users.email]')).toEqual(['sosie.yml: orders.contact_email references a field, by its id, such as users.id.'])
    expect(problems('references: users.email\n')).toEqual(['sosie.yml: references maps fields to the field whose values they hold, such as sessions.account: users.id'])
  })

  it('refuse what the source says otherwise, a circle, and kinds that share no fakes', () => {
    expect(wrong('orders.user_id: orders.id')).toEqual(['sosie.yml: orders.user_id references orders.id, but the source says that it holds the values of users.id. If orders.id holds them too, let it reference users.id.'])
    expect(wrong('users.name: users.name')).toEqual(['sosie.yml: users.name references users.name, which is the field itself.'])
    expect(wrong('users.name: users.city\nusers.city: users.name')[0]).toBe('sosie.yml: users.name references users.city, which references it in turn.')
    expect(wrong('users.active: users.role')).toEqual(['sosie.yml: users.active references users.role, but only text, numbers, ids, addresses and dates share fakes.'])
    expect(wrong('orders.total: users.email')).toEqual(['sosie.yml: orders.total references users.email, but orders.total is decimal and users.email is string: let users.email reference orders.total instead.'])
    expect(wrong('users.profile.role: users.role')).toEqual(['sosie.yml: users.profile.role references users.role, but only text, numbers, ids, addresses and dates share fakes.'])
    // Text holds any value, a number's or an id's too.
    expect(loadRules('references:\n  orders.note: users.uid\n', schema).references.size).toBe(1)
  })

  it('never let a value pass that the file does not list', () => {
    expect(problems('pass:\n  - users.name\nreferences:\n  orders.note: users.name\n')).toEqual([
      'sosie.yml: orders.note references users.name, which passes, and does not pass itself. List both under pass, or neither.',
    ])
    expect(problems('pass:\n  - orders.note\nreferences:\n  orders.note: users.name\n')).toEqual([
      'sosie.yml: orders.note passes but users.name, whose values it shares, does not. List both or neither.',
    ])
    expect(problems('pass:\n  - users.name\nreferences:\n  users.profile.name: users.name\n')).toEqual([
      'sosie.yml: users.profile.name references users.name, which passes: it has no fakes to share.',
    ])
    expect(problems('pass:\n  - users.profile.visits\n')).toEqual(['sosie.yml: users.profile.visits is inside a json field, which passes whole or not at all.'])
  })

  it('at the top, tell a field that no source has, and name the source for one of its own', () => {
    const shared = { references: { 'orders.note': 'users.name', 'invoices.owner': 'users.id' } }
    const shop = rulesFor(schema, { shared, source: 'shop' })
    expect(shop.references.get('orders.note')).toBe('users.name')
    expect(unheldRules(shared, [shop.applied])).toEqual(['sosie.yml: invoices.owner is not a field of any source.'])
    expect(refused(() => rulesFor(schema, { own: { references: { 'orders.note': 'users.nme' } }, source: 'shop' }))[0]).toMatch(/^sosie\.yml: sources\.shop: orders\.note references users\.nme/)
  })
})

/** The problems rulesFor told, by the RulesError it threw. */
const refused = (work: () => unknown): string[] => {
  try {
    work()
  } catch (error) {
    expect(error).toBeInstanceOf(RulesError)
    return (error as RulesError).problems
  }
  throw new Error('expected problems')
}

describe('the top’s formats', () => {
  it('tells a format no source holds, and none that one holds', () => {
    const shared = { format: { 'users.account': 'iban', 'invoices.number': 'iban' } }
    const forShop = rulesFor(schema, { shared, source: 'shop' })
    expect(forShop.format.get('users.account')).toBe('iban')
    expect(unheldRules(shared, [forShop.applied])).toEqual(['sosie.yml: invoices.number is not a field of any source.'])
  })

  it('says how format is written when it is no mapping, at the top or under a source, and says it once', () => {
    for (const format of [['users.account'], 'iban', null]) {
      expect(refused(() => rulesFor(schema, { shared: { format }, source: 'shop' })), String(format)).toEqual(['sosie.yml: format maps fields to formats, such as users.handle: username'])
      expect(refused(() => rulesFor(schema, { own: { format }, source: 'shop' })), String(format)).toEqual(['sosie.yml: sources.shop: format maps fields to formats, such as users.handle: username'])
      expect(unheldRules({ format }, [])).toEqual([])
    }
  })

  it('keeps a top format for a source that learns its fields, quietly, and holds it there', () => {
    const shared = { format: { 'user.handle': 'username' } }
    const learned = rulesFor({ entities: [] }, { shared, source: 'api', learns: true })
    expect(learned.format.get('user.handle')).toBe('username')
    expect(learned.warnings).toEqual([])
    expect(unheldRules(shared, [learned.applied])).toEqual([])
    // A source that knows its fields holds no format for one it does not have.
    const known = rulesFor({ entities: [] }, { shared, source: 'shop' })
    expect(known.format.size).toBe(0)
    expect(unheldRules(shared, [known.applied])).toEqual(['sosie.yml: user.handle is not a field of any source.'])
  })
})
