import { remote } from '@sosie/core'
import { describe, expect, it } from 'vitest'
import { config, hostOf, reason } from '../src/upstream.js'

describe('the upstream session', () => {
  it('is read-only from its start-up, and the connection string cannot undo it', () => {
    const url = new URL(
      'postgres://kim:secret@db:5432/app?sslmode=require&options=-c%20search_path%3Dbilling&statement_timeout=0&client_encoding=SJIS&replication=database&lock_timeout=0',
    )
    const c = config(url, { statementTimeout: 30_000 })
    const string = new URL(c.connectionString!)
    expect([...string.searchParams.keys()]).toEqual(['sslmode'])
    expect(c.options).toBe(
      '-c search_path=billing -c default_transaction_read_only=on -c statement_timeout=30000 -c idle_in_transaction_session_timeout=300000 -c DateStyle=ISO,MDY -c IntervalStyle=postgres -c bytea_output=hex -c standard_conforming_strings=on -c client_encoding=UTF8',
    )
    expect('ssl' in c).toBe(false)
  })

  it('encrypts as the first connection settled, where the connection string does not say', () => {
    const url = new URL('postgres://kim:secret@db:5432/app')
    expect(config(url, { statementTimeout: 1, encrypt: true }).ssl).toEqual({ rejectUnauthorized: false })
    expect(config(url, { statementTimeout: 1, encrypt: false }).ssl).toBe(false)
  })

  it('tells another machine from this one', () => {
    const host = (url: string) => hostOf(new URL(url))
    expect(['postgres://db.example.net/app', 'postgres://10.0.0.7/app', 'postgres://[2001:db8::1]/app', 'postgres://localhost/app?host=db.example.net'].map((u) => remote(host(u)))).toEqual([true, true, true, true])
    expect(['postgres://localhost/app', 'postgres://127.0.0.1:5433/app', 'postgres://[::1]/app', 'postgres:///app?host=/var/run/postgresql', 'postgres://%2Fvar%2Frun/app'].map((u) => remote(host(u)))).toEqual([false, false, false, false, false])
  })

  it('says what to change when the encryption asked for fails, and leaves any other error as it is', () => {
    const url = new URL('postgres://db.example.net/app?sslmode=verify-full')
    const error = (message: string, code?: string) => Object.assign(new Error(message), code && { code })
    expect(reason(error('The server does not support SSL connections'), url)).toMatch(/^the server has no TLS, which the connection string asks for/)
    expect(reason(error('self-signed certificate in certificate chain', 'SELF_SIGNED_CERT_IN_CHAIN'), url)).toMatch(/^self-signed certificate in certificate chain\. .*sslrootcert=/)
    expect(reason(error('password authentication failed for user "kim"', '28P01'), url)).toBe('password authentication failed for user "kim"')
    expect(reason(error('Connection terminated unexpectedly'), url)).toBe('Connection terminated unexpectedly')
    expect(reason(error('Connection terminated unexpectedly'), new URL('postgres://db.example.net/app'))).toMatch(/If the server has no TLS, sslmode=disable connects without it$/)
  })
})
