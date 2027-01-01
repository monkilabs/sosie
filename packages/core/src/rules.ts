import { parse } from 'yaml'
import { FORMATS, type Format } from './fake/formats.js'
import type { Field, FieldType, Schema } from './source.js'

/** sosie.yml, checked against the neutral schema. */
export interface Rules {
  /** Ids of the fields whose values pass unchanged. */
  pass: Set<string>
  /** Formats for fields Sosie cannot tell from their names. */
  format: Map<string, Format>
  /** Fields that hold another field's values, each by the id of that field, where the upstream does not say so. */
  references: Map<string, string>
  /**
   * Format and references for what is inside a json field, by the field's id and the keys to it, `profiles.cv.work.name`:
   * a list adds nothing to the path, and its rule holds for each item. What a path references is a field, or another
   * such path, whose own rule then references itself: both fake in the domain that its id names.
   */
  paths: Map<string, PathRule>
  /** Fields not met yet, for a source that learns its fields: kept, and worth a look. */
  warnings: string[]
}

/** A rule for what is at a path of a json field: one of the two, or both for a path that others reference. */
export interface PathRule {
  format?: Format
  references?: string
}

/** The keys of a rule set, at the top of sosie.yml or under a source. */
export const RULE_KEYS = ['pass', 'format', 'references'] as const

export class RulesError extends Error {
  /** `applied`, from rulesFor: the top's rules the source held all the same, so one that no source holds is told too. */
  constructor(
    readonly problems: string[],
    readonly applied?: Set<string>,
  ) {
    super(problems.join('\n'))
    this.name = 'RulesError'
  }
}

/** A YAML error, by its first line: the rest quotes the text around it. Its colon, which led to that, is a full stop. */
export function yamlProblem(file: string, error: unknown): string {
  return `${file}: ${(error as Error).message.split('\n')[0]!.replace(/:\s*$/, '.')}`
}

export const NO_RULES: Rules = { pass: new Set(), format: new Map(), references: new Map(), paths: new Map(), warnings: [] }

/** Rules as one part of sosie.yml writes them, the top's or a source's: not yet checked. */
export interface RuleSet {
  pass?: unknown
  format?: unknown
  references?: unknown
}

export interface RulesFor {
  /** The source's own rules: each must name its fields. */
  own?: RuleSet
  /** The top's rules, for every source: each holds where its table or collection exists. */
  shared?: RuleSet
  /** For messages. */
  file?: string
  /** The source's name, for messages: `sources.shop: …`. */
  source?: string
  /** The source learns its fields as values come: a field not met yet is kept. */
  learns?: boolean
}

/**
 * The rules one source holds to; which of the top's it holds (`applied`), so that one no source holds is told; and which
 * of those it holds without knowing them (`kept`), as a source that learns its fields does, so that one no source knows
 * is told too.
 */
export type SourceRules = Rules & { applied: Set<string>; kept: Set<string> }

/**
 * A source's rules, checked against its schema; every problem at once, each naming what is wrong. Its own rules must
 * name its fields; the top's hold where their table exists and must name a field there. For a source that `learns`
 * its fields, a field not met yet is kept: its own with a warning, the top's quietly.
 */
export function rulesFor(schema: Schema, { own, shared, file = 'sosie.yml', source, learns = false }: RulesFor): SourceRules {
  const problems: string[] = []
  const fields = new Map<string, Field>()
  for (const entity of schema.entities) for (const field of entity.fields) fields.set(field.id, field)
  const entities = new Map(schema.entities.map((e) => [e.id, e]))
  const rules: SourceRules = { pass: new Set(), format: new Map(), references: new Map(), paths: new Map(), warnings: [], applied: new Set(), kept: new Set() }
  /** Where each reference was written, for the checks once all are read: by the field or the path that has it. */
  const written = new Map<string, { id: string; shared: boolean }>()

  /**
   * What is inside a json column, `profiles.cv.work.name`: the field that holds the document, by the id its values are
   * faked under (a view's column by its table's), and the path as rules are kept. A source that learns its fields has
   * one for each nested value already.
   */
  const inJson = (id: string): string | undefined => {
    if (fields.has(id)) return undefined
    for (let at = id.lastIndexOf('.'); at > 0; at = id.lastIndexOf('.', at - 1)) {
      let field = fields.get(id.slice(0, at))
      if (!field) continue
      if (field.type.kind !== 'json') return undefined
      for (let i = 0; field.references && i < 16; i++) field = fields.get(field.references) ?? { ...field, references: undefined }
      return `${field.id}${id.slice(at).replaceAll('[]', '')}`
    }
    return undefined
  }

  /** Why an id names nothing here, without the file's name. */
  const unknownField = (id: string, shared: boolean) => {
    const entityId = id.includes('.') ? id.slice(0, id.lastIndexOf('.')) : id
    if (!id.includes('.') || !entities.has(entityId)) {
      const hint = suggest(entityId || id, [...entities.keys()])
      return `${entityId || id} is not a table.${hint ? ` Did you mean ${hint}?` : ''}`
    }
    const hint = suggest(id, entities.get(entityId)!.fields.map((f) => f.id))
    const of = shared && source ? ` of ${source}'s ${entityId}` : ''
    return `${id} is not a field${of}.${hint ? ` Did you mean ${hint}?` : ''}${shared && source ? ' A rule for one source goes under it.' : ''}`
  }
  const where = (shared: boolean) => (shared || !source ? `${file}:` : `${file}: sources.${source}:`)

  /** A rule that names nothing here: an error, kept for a source that learns, or for the top's, another source's. */
  const unknown = (id: string, shared: boolean, keep: () => void, held = id) => {
    // Values that name no entity, and Sosie's own words for the API's ($path, $query), are no rule's to pass.
    if (id.startsWith('*.') || id.startsWith('$')) {
      return problems.push(`${where(shared)} ${id} names no entity; a rule names an entity's field, such as orders.status.`)
    }
    const entityId = id.includes('.') ? id.slice(0, id.lastIndexOf('.')) : id
    if (shared && !learns && (!id.includes('.') || !entities.has(entityId))) return // Another source's.
    if (!learns) {
      // Told here: not again as a rule that no source holds.
      if (shared) rules.applied.add(held)
      return problems.push(`${where(shared)} ${unknownField(id, shared)}`)
    }
    keep()
    if (shared) {
      rules.applied.add(held)
      rules.kept.add(held)
    } else rules.warnings.push(`${where(false)} ${unknownField(id, false).replace(/ is not a (table|field)\./, ' is not known yet:')} it applies once Sosie meets it.`)
    return true
  }

  const check = (set: RuleSet | undefined, shared: boolean) => {
    if (!set) return
    if (set.pass !== undefined) {
      if (!Array.isArray(set.pass) || set.pass.some((v) => typeof v !== 'string')) {
        problems.push(`${where(shared)} pass is a list of fields, such as orders.status or countries.*`)
      } else {
        for (const pattern of set.pass as string[]) {
          if (pattern.endsWith('.*')) {
            const entity = entities.get(pattern.slice(0, -2))
            if (!entity) {
              unknown(pattern, shared, () => rules.pass.add(pattern))
            } else {
              for (const field of entity.fields) rules.pass.add(field.id)
              // A source that learns its fields (MongoDB) knows few or none of them yet: the pattern holds for those to come.
              if (learns) rules.pass.add(pattern)
              if (shared) rules.applied.add(pattern)
            }
          } else if (fields.has(pattern)) {
            rules.pass.add(pattern)
            if (shared) rules.applied.add(pattern)
          } else if (inJson(pattern)) {
            if (shared) rules.applied.add(pattern)
            problems.push(`${where(shared)} ${pattern} is inside a json field, which passes whole or not at all.`)
          } else unknown(pattern, shared, () => rules.pass.add(pattern))
        }
      }
    }
    if (set.format !== undefined) {
      if (set.format === null || typeof set.format !== 'object' || Array.isArray(set.format)) {
        problems.push(`${where(shared)} format maps fields to formats, such as users.handle: username`)
        return
      }
      for (const [id, format] of Object.entries(set.format)) {
        if (typeof format !== 'string' || !FORMATS.includes(format as Format)) {
          const hint = typeof format === 'string' ? suggest(format, [...FORMATS]) : undefined
          if (shared) rules.applied.add(`format:${id}`) // Told here, and not again as a field that no source has.
          problems.push(`${where(shared)} ${String(format)} is not a format.${hint ? ` Did you mean ${hint}?` : ''} Formats: ${FORMATS.join(', ')}.`)
        } else if (fields.has(id)) {
          rules.format.set(id, format as Format)
          if (shared) rules.applied.add(`format:${id}`)
        } else if (inJson(id)) {
          rules.paths.set(inJson(id)!, { ...rules.paths.get(inJson(id)!), format: format as Format })
          if (shared) rules.applied.add(`format:${id}`)
        } else unknown(id, shared, () => rules.format.set(id, format as Format), `format:${id}`)
      }
    }
    if (set.references !== undefined) {
      if (set.references === null || typeof set.references !== 'object' || Array.isArray(set.references)) {
        problems.push(`${where(shared)} references maps fields to the field whose values they hold, such as sessions.account: users.id`)
        return
      }
      for (const [id, target] of Object.entries(set.references)) {
        const held = `references:${id}`
        if (typeof target !== 'string') {
          if (shared) rules.applied.add(held)
          problems.push(`${where(shared)} ${id} references a field, by its id, such as users.id.`)
          continue
        }
        const path = inJson(id)
        const keep = () => {
          if (path) rules.paths.set(path, { ...rules.paths.get(path), references: target })
          else rules.references.set(id, target)
          written.set(path ?? id, { id, shared })
        }
        if (!fields.has(id) && !path) {
          unknown(id, shared, keep, held)
          continue
        }
        if (shared) rules.applied.add(held)
        const inside = inJson(target)
        if (inside && path) {
          rules.paths.set(path, { ...rules.paths.get(path), references: inside })
          written.set(path, { id, shared })
        } else if (inside) {
          problems.push(`${where(shared)} ${id} references ${target}, which is inside a json field. Turn the two around: let ${target} reference ${id}.`)
        } else if (!fields.has(target) && !learns) problems.push(`${where(shared)} ${id} references ${target}: ${unknownField(target, shared)}`)
        else keep()
      }
    }
  }
  // The top's first, so a source's own format for a field wins.
  check(shared, true)
  const fromTop = new Set(rules.pass)
  check(own, false)

  for (const [id, target] of rules.references) problems.push(...referenceProblem(id, target))
  for (const [path, rule] of rules.paths) {
    if (rule.references === undefined) continue
    const { id, shared } = written.get(path)!
    if (rule.format) problems.push(`${where(shared)} ${id} references ${rule.references} and has a format: its fakes are those of ${rule.references}. Leave the format out.`)
    const inside = inJson(rule.references)
    if (inside) {
      let next: string | undefined = inside
      for (let i = 0; next !== undefined && next !== path && i <= rules.paths.size; i++) next = rules.paths.get(next)?.references
      if (next === path) problems.push(`${where(shared)} ${id} references ${rule.references}, which ${inside === path ? 'is the same place' : 'references it in turn'}.`)
      const holder = [...rules.pass].find((field) => inside.startsWith(`${field}.`))
      if (holder) problems.push(`${where(shared)} ${id} references ${rule.references}, inside ${holder}, which passes: it has no fakes to share.`)
      continue
    }
    if (rules.pass.has(rule.references)) problems.push(`${where(shared)} ${id} references ${rule.references}, which passes: it has no fakes to share.`)
    else if (fields.has(rule.references) && !SHARED.has(kindOf(fields.get(rule.references)!.type))) problems.push(`${where(shared)} ${id} references ${rule.references}, ${NOT_SHARED}`)
  }

  // A field that shares another's values must pass with it, or joins between them break. Told where its rule is.
  for (const id of rules.pass) {
    const target = rules.references.get(id) ?? fields.get(id)?.references
    if (target && !rules.pass.has(target)) {
      problems.push(`${where(fromTop.has(id))} ${id} passes but ${target}, whose values it shares, does not. List both or neither.`)
    }
  }

  if (problems.length) throw new RulesError(problems, rules.applied)
  // A path that another references fakes under its own id from here on, as the other does: in a document, a path has
  // the lists in it, which sosie.yml does not say.
  for (const { references } of [...rules.paths.values()]) {
    if (!references || !inJson(references)) continue
    const target = rules.paths.get(references)
    if (!target?.references) rules.paths.set(references, { ...target, references })
  }
  return rules

  /** Why a field cannot share the values of the field sosie.yml gives it, if it cannot. */
  function referenceProblem(id: string, target: string): string[] {
    const { shared } = written.get(id)!
    const at = `${where(shared)} ${id} references ${target}`
    const [field, other] = [fields.get(id), fields.get(target)]
    for (let next: string | undefined = target, i = 0; next !== undefined && i <= fields.size; i++) {
      if (next === id) return [`${at}, which ${target === id ? 'is the field itself' : 'references it in turn'}.`]
      next = rules.references.get(next) ?? fields.get(next)?.references
    }
    if (field?.references && !field.guessed && field.references !== target) {
      const instead = other && !other.references && !rules.references.has(target) ? ` If ${target} holds them too, let it reference ${field.references}.` : ''
      return [`${at}, but the source says that it holds the values of ${field.references}.${instead}`]
    }
    if (rules.format.has(id)) return [`${at} and has a format: its fakes are those of ${target}. Leave the format out.`]
    if (!rules.pass.has(id) && rules.pass.has(target)) return [`${at}, which passes, and does not pass itself. List both under pass, or neither.`]
    // Not met yet, in a source that learns its fields.
    if (!field || !other) return []
    if (!SHARED.has(kindOf(field.type)) || !SHARED.has(kindOf(other.type))) return [`${at}, ${NOT_SHARED}`]
    // A fake is drawn as its key's: text holds any, and a number column no word.
    if (kindOf(field.type) !== 'string' && kindOf(field.type) !== kindOf(other.type)) {
      return [`${at}, but ${id} is ${kindOf(field.type)} and ${target} is ${kindOf(other.type)}${kindOf(other.type) === 'string' ? `: let ${target} reference ${id} instead` : ''}.`]
    }
    return []
  }
}

/** Kinds whose fakes are drawn and kept, so that two fields can share them. A flag's or a label's fake is a shuffle. */
const SHARED = new Set<FieldType['kind']>(['string', 'integer', 'decimal', 'uuid', 'ip', 'objectid', 'date', 'datetime', 'time'])
const NOT_SHARED = 'but only text, numbers, ids, addresses and dates share fakes.'
/** A field's kind, or that of an array's items. */
const kindOf = (type: FieldType): FieldType['kind'] => (type.kind === 'array' ? kindOf(type.of) : type.kind)

/**
 * The top's rules that only a source that learns its fields kept, and no source knows: kept, as they may name a field
 * not met yet, and told, as they may be a typo.
 */
export function unmetRules(sources: SourceRules[], file = 'sosie.yml'): string[] {
  const known = new Set<string>()
  const kept = new Set<string>()
  for (const rules of sources) {
    for (const id of rules.applied) if (!rules.kept.has(id)) known.add(id)
    for (const id of rules.kept) kept.add(id)
  }
  return [...kept].filter((id) => !known.has(id)).map((id) => `${file}: ${id.replace(/^(format|references):/, '')} is not known yet: it applies once Sosie meets it.`)
}

/** The top's rules no source held: a typo, or a source missing from sosie.yml. Every one of them, at once. */
export function unheldRules(shared: RuleSet, held: Iterable<Set<string>>, file = 'sosie.yml', known: string[] = []): string[] {
  const meant = (id: string) => {
    const hint = suggest(id, known)
    return hint ? ` Did you mean ${hint}?` : ''
  }
  const all = new Set<string>()
  for (const set of held) for (const id of set) all.add(id)
  const problems: string[] = []
  for (const pattern of Array.isArray(shared.pass) ? (shared.pass as unknown[]) : []) {
    if (typeof pattern === 'string' && !all.has(pattern)) problems.push(`${file}: ${pattern} names no table of any source.${meant(pattern)}`)
  }
  for (const key of ['format', 'references'] as const) {
    const set = shared[key]
    if (!set || typeof set !== 'object' || Array.isArray(set)) continue
    for (const id of Object.keys(set)) if (!all.has(`${key}:${id}`)) problems.push(`${file}: ${id} is not a field of any source.${meant(id)}`)
  }
  return problems
}

/**
 * Parse and check rules alone, as one source holds to them: a file of `pass`, `format` and `references` and nothing else. Every
 * problem is reported at once, each naming what is wrong. For a source that `learns` its fields, a field not met yet
 * is kept, with a warning.
 */
export function loadRules(text: string, schema: Schema, file = 'sosie.yml', { learns = false } = {}): Rules {
  let doc: unknown
  try {
    doc = parse(text)
  } catch (error) {
    throw new RulesError([yamlProblem(file, error)])
  }
  if (doc == null) return NO_RULES
  if (typeof doc !== 'object' || Array.isArray(doc)) throw new RulesError([`${file}: expected the keys pass, format and references.`])
  const problems: string[] = []
  for (const key of Object.keys(doc)) {
    if ((RULE_KEYS as readonly string[]).includes(key)) continue
    const hint = suggest(key, [...RULE_KEYS])
    problems.push(`${file}: ${key} is not a key.${hint ? ` Did you mean ${hint}?` : ''} Keys: ${RULE_KEYS.join(', ')}.`)
  }
  let rules: SourceRules | undefined
  try {
    rules = rulesFor(schema, { own: doc as RuleSet, file, learns })
  } catch (error) {
    if (!(error instanceof RulesError)) throw error
    problems.unshift(...error.problems)
  }
  if (problems.length) throw new RulesError(problems)
  const { applied: _, ...plain } = rules!
  return plain
}

/** The closest candidate, when it is close enough to be a typo. */
export function suggest(input: string, candidates: string[]): string | undefined {
  let best: string | undefined
  let bestDistance = Infinity
  for (const candidate of candidates) {
    const d = distance(input.toLowerCase(), candidate.toLowerCase())
    if (d < bestDistance) {
      best = candidate
      bestDistance = d
    }
  }
  return best !== undefined && bestDistance <= Math.max(2, Math.floor(input.length / 4)) ? best : undefined
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0]!
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const current = row[j]!
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1))
      previous = current
    }
  }
  return row[b.length]!
}
