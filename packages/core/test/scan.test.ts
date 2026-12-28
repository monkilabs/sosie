import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { scan } from '../src/scan.js'
import { Store } from '../src/store.js'

describe('sosie scan', () => {
  const store = Store.open(join(mkdtempSync(join(tmpdir(), 'sosie-scan-')), 'store'))
  const unique = { unique: true, scannable: true }
  store.fake('format:email', 'quill.vantablack@canary-mail.test', unique, () => 'kim@example.net')
  store.fake('format:full_name', 'Quillon Vantablack', unique, () => 'Kim Novak')
  store.fake('users.account', '7739182046', unique, () => '1234567890')
  store.fake('users.id', '4821', unique, () => '9')
  const index = store.scanIndex()

  const dir = mkdtempSync(join(tmpdir(), 'sosie-transcripts-'))
  writeFileSync(
    join(dir, 'leaky.jsonl'),
    [
      '{"role":"tool","content":"kim@example.net, Kim Novak"}',
      '{"role":"tool","content":"QUILLON  vantablack."}',
      '{"role":"assistant","content":"order 4821 on port 5432"}',
      '{"role":"tool","content":"mail: <Quill.Vantablack@canary-mail.test>"}',
      '{"role":"tool","content":"account 7739182046"}',
    ].join('\n'),
  )
  // As transcripts hold them: values right after JSON escapes.
  writeFileSync(
    join(dir, 'escaped.jsonl'),
    [
      '{"content":"email\\nquill.vantablack@canary-mail.test\\n(1 row)"}',
      '{"content":"name\\tQuillon Vantablack"}',
      '{"content":"\\u0051uillon Vantablack"}',
    ].join('\n'),
  )
  writeFileSync(join(dir, 'clean.md'), 'Kim Novak (kim@example.net) owns account 1234567890.\n')
  writeFileSync(join(dir, 'image.bin'), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from('Quillon Vantablack')]))
  mkdirSync(join(dir, 'node_modules'))
  writeFileSync(join(dir, 'node_modules', 'x.js'), 'Quillon Vantablack')

  it('finds real values whatever their case and punctuation, and says where, never what', async () => {
    const result = await scan([dir], [index])
    expect(result.findings).toEqual([
      { file: join(dir, 'escaped.jsonl'), line: 1, domain: 'format:email' },
      { file: join(dir, 'escaped.jsonl'), line: 2, domain: 'format:full_name' },
      { file: join(dir, 'escaped.jsonl'), line: 3, domain: 'format:full_name' },
      { file: join(dir, 'leaky.jsonl'), line: 2, domain: 'format:full_name' },
      { file: join(dir, 'leaky.jsonl'), line: 4, domain: 'format:email' },
      { file: join(dir, 'leaky.jsonl'), line: 5, domain: 'users.account' },
    ])
  })

  it('counts the text files it read, skipping binaries and node_modules', async () => {
    expect((await scan([dir], [index])).files).toBe(3)
  })

  it('finds a phone number by its digits, however either is grouped, and no plain number that only looks like one', async () => {
    const phones = Store.open(join(mkdtempSync(join(tmpdir(), 'sosie-phones-')), 'store'))
    phones.fake('format:phone', '+46 70 555 01 42', unique, () => '+46 73 918 22 60')
    phones.fake('format:phone', '(555) 010-1234', unique, () => '(555) 867-5309')
    phones.fake('users.id', '12345678', unique, () => '87654321')
    phones.fake('orders.day', '2026-12-28', { unique: false, scannable: false }, () => '2024-01-02')
    const found = async (text: string) => {
      const file = join(mkdtempSync(join(tmpdir(), 'sosie-phone-')), 'log.txt')
      writeFileSync(file, `${text}\n`)
      return (await scan([file], [phones.scanIndex()])).findings.map((f) => f.domain)
    }
    for (const text of ['+46 70 555 01 42', 'Call +46705550142 now', '{"phone":"+46 70-555 01 42"}', '+46 (70) 555.01.42', 'tel 555-010-1234', '5550101234']) {
      expect(await found(text), text).toEqual(['format:phone'])
    }
    // Its fake, one digit off, a number no phone was, numbers beside each other, and a day.
    for (const text of ['+46 73 918 22 60', '+46739182260', '+46 70 555 01 43', '1234 5678', '20261228']) expect(await found(text), text).toEqual([])
    expect(await found('id 12345678')).toEqual(['users.id'])
  })

  it('looks for a phone number that an earlier version stored as it was written, once it meets it again', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'sosie-earlier-')), 'store')
    const before = Store.open(dir)
    before.fake('format:phone', '+46 70 555 01 42', unique, () => '+46 73 918 22 60')
    before.close()
    const db = new DatabaseSync(join(dir, 'store.db'))
    db.exec("UPDATE value SET scannable = 0, mac_ci = x'00'")
    db.close()
    const now = Store.open(dir)
    expect(now.scanIndex().size).toBe(0)
    expect(now.fake('format:phone', '+46 70 555 01 42', unique, () => 'another')).toBe('+46 73 918 22 60')
    expect(now.scanIndex().size).toBe(1)
    now.close()
  })

  it('finds nothing in fakes', async () => {
    expect((await scan([join(dir, 'clean.md')], [index])).findings).toEqual([])
  })
})
