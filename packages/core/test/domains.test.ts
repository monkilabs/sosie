import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createFaker } from '../src/fake/index.js'
import { loadRules } from '../src/rules.js'
import type { Field, FieldType, Schema } from '../src/source.js'
import { Store, storeDir } from '../src/store.js'

/** A source that learns its fields as values come knows none at start, or those a validator names. */
const start = (references: string, { schema = { entities: [] } as Schema, more = '' } = {}) => {
  const rules = loadRules(`references:\n${references}${more}`, schema, 'sosie.yml', { learns: true })
  return createFaker({ schema, rules, store: Store.open(storeDir(mkdtempSync(join(tmpdir(), 'sosie-domains-')))) })
}
const field = (id: string, kind: 'string' | 'integer' = 'string'): Field => ({ id, name: id.split('.').at(-1)!, type: { kind } as FieldType })

describe('references to a field not met yet', () => {
  it.each([
    ['logins.who', 'users.email', 'quill.vantablack@canary-mail.test'],
    ['logins.town', 'users.city', 'Vantaville'],
    ['logins.home', 'users.address.city', 'Vantaville'],
    ['logins.tel', 'users.phone', '+420 777 912 345'],
    // `name` is a person's only in a collection of people.
    ['logins.person', 'users.name', 'Quillon Vantablack'],
    ['logins.shop', 'shops.name', 'Obsidian Row'],
    ['logins.code', 'accounts.code', 'ZQ-771'],
  ])('%s fakes as %s does, whichever is met first', (id, target, real) => {
    for (const first of [id, target]) {
      const faker = start(`  ${id}: ${target}\n`)
      faker.value(real, field(first))
      const fake = faker.value(real, field(id)) as string
      expect(fake).not.toBe(real)
      expect(faker.value(real, field(target))).toBe(fake)
      // Each is found by the fake the other showed.
      expect(faker.request().lookup(fake, field(id))).toBe(real)
      expect(faker.request().lookup(fake, field(target))).toBe(real)
    }
  })

  it('holds the format sosie.yml gives the other field, and goes through a third', () => {
    const faker = start('  logins.who: users.handle\n  visits.by: logins.who\n', { more: 'format:\n  users.handle: username\n' })
    const fake = faker.value('quillon_v', field('visits.by'))
    expect(faker.value('quillon_v', field('logins.who'))).toBe(fake)
    expect(faker.value('quillon_v', field('users.handle'))).toBe(fake)
  })

  it('holds for a field that a validator names, whose other field is not', () => {
    const schema: Schema = { entities: [{ id: 'logins', name: 'logins', fields: [field('logins.who')] }] }
    const faker = start('  logins.who: users.email\n', { schema })
    expect(faker.value('quill.vantablack@canary-mail.test', field('logins.who'))).toBe(faker.value('quill.vantablack@canary-mail.test', field('users.email')))
  })

  it('fakes an id kept as text as the ObjectId it is, in either direction', () => {
    const id = '64b7f0c2a1b2c3d4e5f60001'
    const held = (field: Field): Field => ({ ...field, type: { kind: 'objectid' } })
    for (const [text, objectId] of [['notes.by', 'users._id'], ['users.legacy', 'notes.by']]) {
      for (const rule of [`  ${text}: ${objectId}\n`, `  ${objectId}: ${text}\n`]) {
        const faker = start(rule)
        const fake = faker.value(id, field(text!)) as string
        expect(fake, rule).toMatch(/^[0-9a-f]{24}$/)
        expect(fake, rule).not.toBe(id)
        expect(faker.value(id, held(field(objectId!))), rule).toBe(fake)
        expect(faker.request().lookup(fake, field(text!)), rule).toBe(id)
        expect(faker.request().lookup(fake, held(field(objectId!))), rule).toBe(id)
      }
    }
    // Text that is no id is the field's own, and so is an id where sosie.yml says nothing of the field.
    const faker = start('  notes.by: users._id\n')
    expect(faker.value('nobody', field('notes.by'))).toBe(faker.value('nobody', field('users._id')))
    expect(faker.value(id, field('notes.ref'))).not.toBe(faker.value(id, field('notes.by')))
  })

  it('draws a number for a number, whatever its name', () => {
    const faker = start('  logins.tel: users.phone\n')
    const fake = faker.value('7739182046', field('logins.tel', 'integer'))
    expect(fake).toMatch(/^[1-9]\d+$/)
    expect(faker.value('7739182046', field('users.phone', 'integer'))).toBe(fake)
  })
})
