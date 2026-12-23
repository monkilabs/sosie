import { describe, expect, it } from 'vitest'
import { own, readyStatus } from '../src/sample-worker.js'

const message = (type: string, body: string) => {
  const bytes = Buffer.alloc(5 + Buffer.byteLength(body))
  bytes.write(type, 0, 'latin1')
  bytes.writeInt32BE(bytes.length - 1, 1)
  bytes.write(body, 5)
  return bytes
}

describe('the statements of a client of the sample', () => {
  it.each([
    ['a Parse', 'P', 'find\0SELECT $1\0\0\0', '7:find\0SELECT $1\0\0\0'],
    ['a Bind, after its portal', 'B', 'p1\0find\0\0\0', 'p1\x007:find\0\0\0'],
    ['a Describe of a statement', 'D', 'Sfind\0', 'S7:find\0'],
    ['a Close of a statement', 'C', 'Sfind\0', 'S7:find\0'],
  ])('get a name of the client’s own in %s', (_, type, sent, renamed) => {
    expect(own(message(type, sent), 7).message).toEqual(message(type, renamed))
  })

  it.each([
    ['a portal', 'D', 'Pp1\0'],
    ['an Execute', 'E', 'p1\0\0\0\0\0'],
    ['a Sync', 'S', ''],
  ])('leave %s as it is', (_, type, sent) => {
    expect(own(message(type, sent), 7)).toEqual({ message: message(type, sent) })
  })

  it('tell the unnamed one, which the next replaces, from a named one', () => {
    expect(own(message('P', '\0SELECT 1\0\0\0'), 7)).toMatchObject({ parsed: '7:', unnamed: true })
    expect(own(message('P', 'find\0SELECT 1\0\0\0'), 7)).toMatchObject({ parsed: '7:find', unnamed: false })
  })
})

describe('the transaction status', () => {
  it('is the last ReadyForQuery’s, and none without one', () => {
    expect(readyStatus(Buffer.concat([message('1', ''), message('Z', 'T'), message('C', 'SELECT 1\0'), message('Z', 'I')]))).toBe('I')
    expect(readyStatus(Buffer.concat([message('Z', 'E')]))).toBe('E')
    expect(readyStatus(message('D', 'Z\0\0\0\x05I'))).toBeUndefined()
    expect(readyStatus(new Uint8Array())).toBeUndefined()
  })
})
