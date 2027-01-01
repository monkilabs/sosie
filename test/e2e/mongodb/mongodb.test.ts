import { Binary, BSON, Decimal128, Double, Int32, Long, MongoClient, ObjectId, type Db, type Document } from 'mongodb'
import { connect } from 'node:net'
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest'
import { canariesIn } from '../canaries.js'
import { IDS } from './seed.js'
import { startSosie } from './sosie.js'

let sosie: Awaited<ReturnType<typeof startSosie>>
let db: Db
let truthClient: MongoClient
let truth: Db
/** Everything Sosie returned in this file, searched for canaries at the end. */
const seen: unknown[] = []
const keep = <T>(value: T): T => {
  seen.push(value)
  return value
}

const all = async (collection: string, filter: Document = {}, options: Document = {}) => keep(await db.collection(collection).find(filter, options).toArray())
const aggregate = async (collection: string, pipeline: Document[]) => keep(await db.collection(collection).aggregate(pipeline).toArray())
const refused = async (work: Promise<unknown>) => {
  try {
    await work
  } catch (error) {
    seen.push((error as Error).message)
    return error as { code: number; message: string }
  }
  throw new Error('expected it to be refused')
}

beforeAll(async () => {
  sosie = await startSosie()
  db = (await sosie.client()).db()
  truthClient = new MongoClient(inject('mongodbUpstream'), { serverMonitoringMode: 'poll' })
  await truthClient.connect()
  truth = truthClient.db()
})

afterAll(async () => {
  await truthClient?.close()
  await sosie?.close()
  const text = BSON.EJSON.stringify(seen, { relaxed: false })
  expect(canariesIn(text)).toEqual([])
  // The seed's ObjectIds are real values too.
  for (const id of Object.values(IDS)) expect(text).not.toContain(id.toHexString())
})

describe('reading through Sosie', () => {
  it('returns every document, every value faked, each in its own BSON type', async () => {
    const users = await all('users', {}, { sort: { _id: 1 } })
    const real = await truth.collection('users').find({}, { sort: { _id: 1 } }).toArray()
    expect(users).toHaveLength(real.length)
    const first = users.find((u) => u.score instanceof Decimal128)!
    expect(first._id).toBeInstanceOf(ObjectId)
    expect(first.email).toMatch(/@example\.(com|net|org)$/)
    expect(first.score).toBeInstanceOf(Decimal128)
    // The driver gives a Long that fits a number as one.
    expect(typeof first.balance === 'number' || first.balance instanceof Long).toBe(true)
    expect(first.createdAt).toBeInstanceOf(Date)
    expect(first.avatar).toBeInstanceOf(Binary)
    expect(first.externalId).toBeInstanceOf(Binary)
    expect(first.externalId.sub_type).toBe(Binary.SUBTYPE_UUID)
    expect(typeof first.active).toBe('boolean')
    expect(first.address).toEqual({ city: expect.any(String), street: expect.any(String) })
  })

  it('fakes a field a nested projection names, as a dotted one', async () => {
    const dotted = await all('users', {}, { projection: { 'address.city': 1 }, sort: { _id: 1 } })
    const nested = await all('users', {}, { projection: { address: { city: 1 } }, sort: { _id: 1 } })
    const projected = await aggregate('users', [{ $sort: { _id: 1 } }, { $project: { address: { city: true } } }])
    expect(nested).toEqual(dotted)
    expect(projected).toEqual(dotted)
    expect(canariesIn(JSON.stringify([nested, projected]))).toEqual([])
  })

  it('fakes the keys a pipeline makes from values', async () => {
    const [byRole] = await aggregate('users', [
      { $group: { _id: '$role', n: { $sum: 1 } } },
      { $group: { _id: null, roles: { $push: { k: '$_id', v: '$n' } } } },
      { $replaceWith: { $arrayToObject: '$roles' } },
    ])
    expect(Object.keys(byRole!).sort()).not.toEqual(['admin', 'editor', 'viewer'])
    expect(Object.keys(byRole!).filter((k) => ['admin', 'editor', 'viewer'].includes(k))).toEqual([])
    // MongoDB's own keys stay.
    const [pairs] = await aggregate('users', [{ $limit: 1 }, { $project: { _id: 0, p: { $objectToArray: '$address' } } }])
    expect(Object.keys(pairs!.p[0])).toEqual(['k', 'v'])
  })

  it('keeps BSON’s numbers as they are: an Int32 an Int32, a Double a Double', async () => {
    const raw = await db.collection('users').find({}, { promoteValues: false, sort: { _id: 1 }, limit: 2 }).toArray()
    keep(raw)
    expect(raw[0]!.visits).toBeInstanceOf(Int32)
    expect(raw[0]!.rating).toBeInstanceOf(Double)
    expect(raw[0]!.balance).toBeInstanceOf(Long)
  })

  it('keeps references: an ObjectId is the same fake wherever it is held', async () => {
    const users = await all('users')
    const orders = await all('orders')
    const ids = new Set(users.map((u) => u._id.toHexString()))
    for (const order of orders) expect(ids.has(order.userId.toHexString())).toBe(true)
    const joined = await aggregate('orders', [
      { $lookup: { from: 'users', localField: 'userId', foreignField: '_id', as: 'user' } },
      { $unwind: '$user' },
      { $project: { userId: 1, 'user._id': 1, 'user.email': 1 } },
    ])
    expect(joined).toHaveLength(5)
    for (const order of joined) {
      expect(order.user._id.equals(order.userId)).toBe(true)
      expect(users.find((u) => u._id.equals(order.userId))!.email).toBe(order.user.email)
    }
  })

  it('joins fields that sosie.yml says hold the same values, though no validator names them', async () => {
    const rules = 'references:\n  users.contacts.value: users.email\n  users.tags: users.address.city\n  orders.buyer: users._id\n'
    const own = await startSosie({ rules })
    try {
      const users = (await own.client()).db(own.database).collection('users')
      // A search by the fake one field shows finds the other: read from the field that references first.
      const contact = (await users.findOne({ _id: IDS.quill }, { projection: { contacts: 1, tags: 1 } }))!
      keep(contact)
      const quill = (await users.findOne({ email: contact.contacts[0].value }))!
      keep(quill)
      expect(quill.email).toBe(contact.contacts[0].value)
      expect(contact.tags).toContain(quill.address.city)
      expect(await users.countDocuments({ tags: quill.address.city })).toBe(1)
      // An id kept as text, as applications keep them, is the ObjectId's fake, written out.
      const orders = (await own.client()).db(own.database).collection('orders')
      const order = keep((await orders.findOne({ buyer: { $exists: true } }))!)
      expect((await users.findOne({ _id: new ObjectId(order.buyer as string) }))!.email).toBe(quill.email)
      expect(await orders.countDocuments({ buyer: quill._id.toHexString() })).toBe(1)
    } finally {
      await own.close()
    }
  })

  it('fakes each value of a pipeline by where it came from: a field’s by its field, what it computes by type', async () => {
    const [first] = await all('users', {}, { sort: { _id: 1 }, limit: 1 })
    const [renamed] = await aggregate('users', [
      { $match: { _id: first!._id } },
      { $project: { _id: 0, e: '$email', city: '$address.city', upper: { $toUpper: '$fullName' }, word: { $literal: 'hello' } } },
    ])
    expect(renamed!.e).toBe(first!.email)
    expect(renamed!.city).toBe(first!.address.city)
    expect(renamed!.upper).not.toBe(first!.fullName.toUpperCase())
    expect(renamed!.word).toBe('hello')
    // A count passes; the values a group gathers are faked by their field.
    const groups = await aggregate('users', [{ $group: { _id: '$country', n: { $sum: 1 }, emails: { $push: '$email' } } }])
    expect(groups.map((g) => g.n).sort((a, b) => a - b)).toEqual([1, 1, 38])
    expect(groups.flatMap((g) => g.emails)).toContain(first!.email)
    expect(await aggregate('users', [{ $match: { active: true } }, { $count: 'total' }])).toEqual([{ total: 20 }])
    expect(await db.collection('users').countDocuments({ active: false })).toBe(20)
  })

  it('fakes a view’s fields as its collection’s, through the view’s pipeline', async () => {
    // Not { active: true }: a boolean is faked too, so that filter may mean the real false.
    const users = await all('users')
    const view = await all('active_users')
    expect(view).toHaveLength(20)
    for (const doc of view) expect(users.find((u) => u._id.equals(doc._id))?.email).toBe(doc.email)
    const [first] = view
    expect((await all('active_users', { email: first!.email }))[0]!._id.equals(first!._id)).toBe(true)
  })

  it('learns each field from the documents, for describe', async () => {
    await all('orders', {}, { limit: 1 })
    await new Promise((r) => setTimeout(r, 700))
    const latest = sosie.learned.at(-1)!
    const orders = latest.entities.find((e) => e.id === 'orders')!
    expect(orders.fields.map((f) => f.id)).toEqual(expect.arrayContaining(['orders._id', 'orders.userId', 'orders.total', 'orders.items.sku']))
    expect(orders.fields.find((f) => f.id === 'orders.userId')!.type).toEqual({ kind: 'objectid' })
  })
})

describe('querying by what you saw', () => {
  it('finds a document by a fake email, _id or reference, alone, in $in, $eq and $elemMatch', async () => {
    const [first] = await all('users', { tags: { $size: 2 } })
    const byEmail = await db.collection('users').findOne({ email: first!.email })
    const byId = await db.collection('users').findOne({ _id: first!._id })
    const byIn = await all('users', { email: { $in: [first!.email, 'nobody@example.com'] } })
    const byEq = await all('users', { 'address.city': { $eq: first!.address.city }, _id: first!._id })
    const byElem = await all('users', { contacts: { $elemMatch: { value: first!.contacts[0].value } } })
    for (const doc of [byEmail, byId, byIn[0], byEq[0], byElem[0]]) expect(doc!.fullName).toBe(first!.fullName)
    keep([byEmail, byId])
    expect(await db.collection('orders').countDocuments({ userId: first!._id })).toBe(2)
    expect(await db.collection('orders').distinct('status', { userId: first!._id })).toHaveLength(2)
  })

  it('finds a document by a fake compared in $expr, either way round, in $in, and under a $not without its array', async () => {
    const [first] = await all('users', { tags: { $size: 2 } })
    const byEq = await all('users', { $expr: { $eq: ['$email', first!.email] } })
    const byRoot = await all('users', { $expr: { $eq: [{ $literal: first!.email }, '$$ROOT.email'] } })
    const byIn = await all('users', { $expr: { $and: [{ $in: ['$_id', [first!._id]] }, { $ne: ['$email', 'nobody@example.com'] }] } })
    const byNot = await all('users', { $expr: { $not: { $ne: ['$email', first!.email] } } })
    const piped = await db.collection('users').aggregate([{ $match: { $expr: { $eq: ['$address.city', first!.address.city] } } }, { $match: { _id: first!._id } }]).toArray()
    for (const docs of [byEq, byRoot, byIn, byNot, piped]) expect(docs.map((d) => d.fullName)).toEqual([first!.fullName])
    keep([byEq, byRoot, byIn, byNot, piped])
  })

  it('turns back a $match after a $group by what the group made', async () => {
    const [first] = await all('users', { tags: { $size: 2 } })
    const groups = await aggregate('users', [{ $group: { _id: '$email', n: { $sum: 1 } } }, { $match: { _id: first!.email } }])
    expect(groups).toEqual([{ _id: first!.email, n: 1 }])
    const union = await aggregate('countries', [{ $match: { _id: 'none' } }, { $unionWith: { coll: 'users', pipeline: [{ $match: { email: first!.email } }] } }])
    // Found by its fake; what a union gives is faked by its type, as MongoDB says not which collection it came from.
    expect(union).toHaveLength(1)
    expect(Object.keys(union[0]!)).toContain('fullName')
  })
})

describe('the guard', () => {
  it.each([
    ['insertOne', () => db.collection('users').insertOne({ x: 1 })],
    ['updateOne', () => db.collection('users').updateOne({}, { $set: { x: 1 } })],
    ['deleteMany', () => db.collection('users').deleteMany({})],
    ['drop', () => db.collection('orders').drop()],
    ['createIndex', () => db.collection('users').createIndex({ x: 1 })],
    ['$out', () => db.collection('users').aggregate([{ $out: 'copy' }]).toArray()],
    ['$merge', () => db.collection('users').aggregate([{ $merge: { into: 'copy' } }]).toArray()],
    ['$where', () => db.collection('users').find({ $where: 'true' }).toArray()],
    ['$function', () => db.collection('users').aggregate([{ $addFields: { x: { $function: { body: 'function() { return 1 }', args: [], lang: 'js' } } } }]).toArray()],
    [
      '$function in let',
      () =>
        db
          .collection('users')
          .aggregate([{ $match: { $expr: { $eq: ['$$f', 1] } } }], { let: { f: { $function: { body: 'function() { return 1 }', args: [], lang: 'js' } } } })
          .toArray(),
    ],
    ['explain', () => db.collection('users').find({}).explain()],
    ['the admin database', () => db.client.db('admin').collection('system.users').find().toArray()],
    ['the local database', () => db.client.db('local').collection('oplog.rs').find().toArray()],
    ['system.profile', () => db.collection('system.profile').find().toArray()],
    ['$currentOp', () => db.client.db('admin').aggregate([{ $currentOp: {} }]).toArray()],
  ])('refuses %s, and says why', async (_, work) => {
    const error = await refused(work())
    expect(error.message).toMatch(/Sosie|read-only/)
  })

  it('runs no transaction', async () => {
    const client = db.client
    const session = client.startSession()
    try {
      session.startTransaction()
      const error = await refused(db.collection('users').findOne({}, { session }))
      expect(error.message).toMatch(/transactions/)
    } finally {
      await session.endSession()
    }
  })

  it('passes every field of a collection sosie.yml names with .*, as they are met', async () => {
    const lenient = await startSosie({ rules: 'pass:\n  - countries.*\n' })
    const countries = keep(await (await lenient.client()).db().collection('countries').find({}, { sort: { _id: 1 } }).toArray())
    expect(countries).toEqual([
      { _id: 'AT', name: 'Austria' },
      { _id: 'CZ', name: 'Czechia' },
      { _id: 'SK', name: 'Slovakia' },
    ])
    await lenient.close()
  })

  it('warns of a login that can write, and still writes nothing', async () => {
    const admin = await startSosie({ upstream: inject('mongodbAdmin') })
    expect(admin.warnings.join(' ')).toMatch(/administrator|can change data/)
    const other = (await admin.client()).db()
    expect((await refused(other.collection('users').insertOne({ x: 1 }))).code).toBe(13)
    await admin.close()
    expect(await truth.collection('users').countDocuments({ x: 1 })).toBe(0)
  })

  it('answers the handshake itself, and takes no login', async () => {
    const hello = await db.admin().command({ hello: 1 })
    expect(hello.isWritablePrimary).toBe(true)
    expect(hello.setName).toBeUndefined()
    const withLogin = new MongoClient(sosie.address.replace('mongodb://', 'mongodb://kim:secret@'), { serverSelectionTimeoutMS: 3000 })
    await expect(withLogin.connect()).rejects.toThrow(/takes no login/)
    await withLogin.close()
  })
})

describe('cursors and limits', () => {
  it('reads a cursor in batches, and closes one the client closes', async () => {
    const cursor = db.collection('users').find().batchSize(7)
    let n = 0
    for await (const doc of cursor) {
      keep(doc)
      n++
    }
    expect(n).toBe(40)
    const open = db.collection('users').find().batchSize(2)
    await open.next()
    await open.close()
  })

  it('continues a cursor of a client’s session from any connection, as a driver’s pool may', async () => {
    /** One command over a socket of its own, as OP_MSG. */
    const raw = async (doc: Record<string, unknown>) => {
      const url = new URL(sosie.address)
      const socket = connect(Number(url.port), url.hostname)
      const body = BSON.serialize(doc)
      const head = Buffer.alloc(21)
      head.writeInt32LE(21 + body.length, 0)
      head.writeInt32LE(1, 4)
      head.writeInt32LE(2013, 12)
      socket.write(Buffer.concat([head, body]))
      let got = Buffer.alloc(0)
      for await (const chunk of socket) {
        got = Buffer.concat([got, chunk as Buffer])
        if (got.length >= 4 && got.length >= got.readInt32LE(0)) break
      }
      socket.destroy()
      return BSON.deserialize(got.subarray(21))
    }
    const lsid = { id: new BSON.UUID() }
    const opened = await raw({ find: 'users', batchSize: 1, lsid, $db: sosie.database })
    const next = await raw({ getMore: opened.cursor.id, collection: 'users', batchSize: 1, lsid, $db: sosie.database })
    keep(next)
    expect(next.cursor.nextBatch).toHaveLength(1)
    // Another session's getMore finds no such cursor; the session's end closes it.
    const stranger = await raw({ getMore: opened.cursor.id, collection: 'users', lsid: { id: new BSON.UUID() }, $db: sosie.database })
    expect(stranger.code).toBe(43)
    await raw({ endSessions: [lsid], $db: 'admin' })
    expect((await raw({ getMore: opened.cursor.id, collection: 'users', lsid, $db: sosie.database })).code).toBe(43)
  })

  it('lets no client continue or close another client’s cursor', async () => {
    const other = (await sosie.client()).db()
    const opened = await db.command({ find: 'users', batchSize: 1 })
    const id = opened.cursor.id
    await expect(other.command({ getMore: id, collection: 'users' })).rejects.toMatchObject({ code: 43 })
    expect((await other.command({ killCursors: 'users', cursors: [id] })).cursorsKilled).toEqual([])
    const next = await db.command({ getMore: id, collection: 'users', batchSize: 1 })
    keep(next)
    expect(next.cursor.nextBatch).toHaveLength(1)
    await db.command({ killCursors: 'users', cursors: [id] })
  })

  it('cuts a cursor at the cap on rows, and says so in the terminal, in its first batch too', async () => {
    const capped = await startSosie({ maxRows: 5 })
    const said = vi.spyOn(process.stderr, 'write')
    try {
      const docs = keep(await (await capped.client()).db().collection('users').find().batchSize(2).toArray())
      expect(docs).toHaveLength(5)
      const first = keep(await (await capped.client()).db().collection('users').find().batchSize(100).toArray())
      expect(first).toHaveLength(5)
      const cuts = said.mock.calls.filter(([line]) => String(line).includes('was cut at max-rows (5).'))
      expect(cuts).toHaveLength(2)
    } finally {
      said.mockRestore()
      await capped.close()
    }
  })
})

describe('errors', () => {
  it('shows an error about the command, and only the code of one that may quote a value', async () => {
    const stage = await refused(db.collection('users').aggregate([{ $nope: {} }]).toArray())
    expect(stage.message).toMatch(/Sosie does not run \$nope/)
    const unknown = await refused(db.collection('users').find({ email: { $nope: 1 } }).toArray())
    expect(unknown.message).toMatch(/unknown operator: \$nope/)
    // $toInt quotes the value it could not convert.
    const conversion = await refused(db.collection('users').aggregate([{ $project: { x: { $toInt: '$email' } } }]).toArray())
    expect(conversion.message).toMatch(/Sosie hides the rest of this message/)
  })

  it('stops a command at the time limit it was started with', async () => {
    const slow = await startSosie({ statementTimeout: 50 })
    const other = (await slow.client()).db()
    // Nine million documents made from nothing, and counted: about 200 ms, far past 50.
    const error = await refused(
      other
        .aggregate([
          { $documents: [{}] },
          { $project: { a: { $range: [0, 3000] } } },
          { $unwind: '$a' },
          { $project: { b: { $range: [0, 3000] } } },
          { $unwind: '$b' },
          { $group: { _id: null, n: { $sum: 1 } } },
        ])
        .toArray(),
    )
    expect(error.code).toBe(50)
    await slow.close()
  })
})
