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
    phones.fake('format:phone', '13800138000', unique, () => '13912345678')
    phones.fake('format:phone', '0171-5550199', unique, () => '0172-9430011')
    for (const text of ['138 0013 8000', '13800138000', '0171 5550199', '01715550199']) expect(await found(text), text).toEqual(['format:phone'])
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

  it('finds a card, an IBAN, a code and a long URL, however they are written', async () => {
    const codes = Store.open(join(mkdtempSync(join(tmpdir(), 'sosie-codes-')), 'store'))
    const real: [string, string, string[]][] = [
      ['users.card', '4242 4242 4242 4242', ['4242424242424242', '4242-4242-4242-4242', 'card 4242 4242 4242 4242 was']],
      ['users.card2', '5555555555554444', ['5555 5555 5555 4444', '5555555555554444']],
      ['format:iban', 'DE44 5001 0517 5407 3249 31', ['DE44500105175407324931', 'de44 5001 0517 5407 3249 31.']],
      ['devices.mac', 'aa:bb:cc:dd:ee:ff', ['AA-BB-CC-DD-EE-FF', 'aabbccddeeff', 'from aa:bb:cc:dd:ee:ff on']],
      ['users.uuid', '3f2b8c1e-9d4a-4c7b-8e21-5a6f7b8c9d0e', ['3f2b8c1e9d4a4c7b8e215a6f7b8c9d0e', '3F2B8C1E-9D4A-4C7B-8E21-5A6F7B8C9D0E']],
      ['users.site', 'https://shop.internal/people/kim/orders/2026/invoice', ['see https://shop.internal/people/kim/orders/2026/invoice.', '"https://shop.internal/people/kim/orders/2026/invoice"']],
      ['format:phone', '+420 777 123 456', ['00420 777 123 456', '+420777123456']],
      ['people.salary', '85250.50', ['earns 85,250.50 a year', '"85,250.50"']],
    ]
    for (const [domain, value] of real) codes.fake(domain, value, unique, () => `fake of ${domain}`)
    for (const [domain, value, texts] of real) {
      for (const text of [value, ...texts]) {
        const file = join(mkdtempSync(join(tmpdir(), 'sosie-code-')), 'log.txt')
        writeFileSync(file, `${text}\n`)
        expect((await scan([file], [codes.scanIndex()])).findings.map((f) => f.domain), text).toEqual([domain])
      }
    }
    const file = join(mkdtempSync(join(tmpdir(), 'sosie-code-')), 'log.txt')
    writeFileSync(file, '2026-12-28 10:22:33 took 4242 ms, 4242 rows, 12 of 4242\nhttps://shop.internal/people/kim\n3f2b8c1e 9d4a\n')
    expect((await scan([file], [codes.scanIndex()])).findings).toEqual([])
  })

  it('finds a value in JSON inside of JSON, and between the colours of a terminal', async () => {
    const email = 'quill.vantablack@canary-mail.test'
    const inner = JSON.stringify({ body: `log:\n${email}\nend` })
    const twice = JSON.stringify({ content: inner })
    const file = join(mkdtempSync(join(tmpdir(), 'sosie-nested-')), 'log.jsonl')
    writeFileSync(file, [inner, twice, JSON.stringify({ line: twice }), `\u001b[32m${email}\u001b[0m`, JSON.stringify({ out: `\u001b[1;32m${email}\u001b[0m` }), `\u001b]8;;https://x.test\u0007${email}\u001b]8;;\u0007`].join('\n'))
    expect((await scan([file], [index])).findings.map((f) => f.line)).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('takes no word of a fake for a finding, though a customer has that name', async () => {
    const names = Store.open(join(mkdtempSync(join(tmpdir(), 'sosie-names-')), 'store'))
    names.fake('format:full_name', 'Quillon Vantablack', unique, () => 'Simon Maggio DVM')
    names.fake('format:first_name', 'Simon', unique, () => 'Alana')
    names.fake('format:street', '1 Vantablack Row', unique, () => '4821 Simon Walk Apt. 12 Rear Building')
    const file = join(mkdtempSync(join(tmpdir(), 'sosie-names-')), 'log.txt')
    writeFileSync(file, 'Simon Maggio DVM ordered\n| Simon Maggio DVM | 4821 Simon Walk Apt. 12 Rear Building |\nSimon ordered\nSimon Maggio ordered, not Simon Maggio DVM\n')
    expect((await scan([file], [names.scanIndex()])).findings.map((f) => [f.line, f.domain])).toEqual([[3, 'format:first_name'], [4, 'format:first_name']])
    names.close()
  })

  it('looks for a field again once it no longer passes', () => {
    const again = Store.open(join(mkdtempSync(join(tmpdir(), 'sosie-again-')), 'store'))
    again.fake('people.salary', '85250.50', unique, () => '11111.11')
    again.unscan('people.salary')
    expect(again.scanIndex().size).toBe(0)
    const dir = again.dir
    again.close()
    const next = Store.open(dir)
    expect(next.fake('people.salary', '85250.50', unique, () => 'another')).toBe('11111.11')
    expect(next.scanIndex().size).toBe(1)
    next.close()
  })

  it('finds a value in a sentence and in a URL', async () => {
    const said = Store.open(join(mkdtempSync(join(tmpdir(), 'sosie-said-')), 'store'))
    said.fake('format:email', 'desmond@achterberg.example', unique, () => 'kim@example.net')
    said.fake('format:full_name', 'Desmond Achterberg', unique, () => 'Kim Novak')
    said.fake('format:username', 'moberholtz', unique, () => 'kim_n')
    for (const [text, domain] of [
      ["Desmond Achterberg's account was charged twice.", 'format:full_name'],
      ['Desmond Achterberg’s account', 'format:full_name'],
      ["desmond@achterberg.example's order", 'format:email'],
      ['GET /users?email=desmond%40achterberg.example&page=2 200', 'format:email'],
      ['cc @moberholtz', 'format:username'],
      ["Kim Novak's order, for kim%40example.net and @kim_n", undefined],
      ['100%', undefined],
    ] as const) {
      const file = join(mkdtempSync(join(tmpdir(), 'sosie-said-')), 'log.txt')
      writeFileSync(file, text)
      expect((await scan([file], [said.scanIndex()])).findings.map((f) => f.domain), text).toEqual(domain ? [domain] : [])
    }
  })

  it('finds nothing in fakes', async () => {
    expect((await scan([join(dir, 'clean.md')], [index])).findings).toEqual([])
  })
})
