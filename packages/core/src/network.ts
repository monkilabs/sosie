import { isIPv4 } from 'node:net'

/** Whether a host is another machine: what goes to this one, or through a socket in a folder, crosses no network. */
export const remote = (host: string) => !(host.startsWith('/') || host.toLowerCase() === 'localhost' || host === '::1' || (isIPv4(host) && host.startsWith('127.')))

/**
 * What the terminal is told at start of a connection to another machine that is not encrypted, and what to do about it.
 * It is the one thing Sosie's fakes do not cover: the way from the database to Sosie, where every value is real.
 */
export const unencrypted = (host: string, advice = 'The database has no TLS: turn it on there, or connect through a tunnel.') =>
  `The connection to ${host} is not encrypted: whoever is on the network between can read the real values Sosie reads. ${advice}`
