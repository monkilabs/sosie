import type { Faker, Field, FieldType, RequestScope, Value } from '@sosie/core'
import { parseArray, serializeArray } from './arrays.js'
import { after, parseRanges, serializeRanges, type Range } from './ranges.js'
import type { Analysis, Target } from './guard.js'
import type { ColumnDescription } from './protocol.js'
import type { Catalog } from './schema.js'

/** How one result column is faked. */
export type ColumnPlan = { pass: true } | { field: Field } | { type: FieldType }

/** Objects initdb creates have OIDs below this: the catalogs and information_schema. */
const FIRST_NORMAL_OID = 16384
/** What a count may come as: a bigint, or what a built-in number or text type makes of one (count(*)::int, ::text). */
const COUNTS = new Set([20, 21, 23, 25, 700, 701, 1043, 1700])

/**
 * Which field each result column came from. Postgres reports each column's
 * table and position, even through SELECT *, aliases, joins, subqueries and
 * views; a column it cannot place was computed, and is faked by its type.
 */
export function planColumns(columns: ColumnDescription[], analysis: Analysis, catalog: Catalog): ColumnPlan[] {
  const targets = expand(analysis.targets, columns, analysis.names)
  return columns.map((column, i): ColumnPlan => {
    // A column Postgres says came from a table Sosie knows is faked, whatever the guard decided.
    const field = column.tableID ? catalog.columns.get(`${column.tableID}:${column.columnID}`) : undefined
    if (field) return { field }
    // A system catalog's column passes. Any other table Postgres names is one Sosie does not know: faked by type.
    if (column.tableID) return column.tableID < FIRST_NORMAL_OID ? { pass: true } : { type: catalog.typeOf(column.dataTypeID) }
    if (analysis.catalogOnly) return { pass: true }
    const target = targets?.[i]
    // count(…) holds no value from a row, where it is Postgres's own count. Nor does a constant the client wrote, or
    // the kind of a json value, which its document shows too.
    if (target === 'count' && COUNTS.has(column.dataTypeID)) return { pass: true }
    if (target === 'constant' || target === 'kind') return { pass: true }
    if (typeof target === 'object') return { field: target }
    return { type: catalog.typeOf(column.dataTypeID) }
  })
}

/**
 * The select list matched to result columns; one * may stand for several. A list whose names are not the columns' is
 * not theirs (a table changed since Sosie read the schema), and says nothing of any.
 */
function expand(targets: Target[] | undefined, columns: ColumnDescription[], names: Analysis['names'] = []): Target[] | undefined {
  if (!targets) return undefined
  const stars = targets.filter((t) => t === 'star').length
  if (stars > 1) return undefined
  const at = targets.indexOf('star')
  const width = columns.length - (targets.length - 1)
  if (stars ? width < 0 : targets.length !== columns.length) return undefined
  const spread = <T>(list: readonly T[], fill: T) => (stars ? [...list.slice(0, at), ...Array<T>(width).fill(fill), ...list.slice(at + 1)] : list)
  const named = spread(targets.map((_, i) => names[i]), undefined)
  if (named.some((name, i) => name !== undefined && name !== columns[i]!.name)) return undefined
  return [...spread<Target>(targets, 'star')]
}

/** One row of text values, faked column by column. */
export function fakeRow(values: (string | null)[], plans: ColumnPlan[], faker: Faker, sent = '', scope?: RequestScope): (string | null)[] {
  return values.map((value, i) => {
    const plan = plans[i]
    if (value === null || !plan || 'pass' in plan) return value
    const type = 'field' in plan ? plan.field.type : plan.type
    const fake = (v: Value) => ('field' in plan ? faker.value(v, plan.field, scope) : faker.computed(v, plan.type, sent, scope))
    if (type.kind === 'array') {
      try {
        const { bounds, items } = parseArray(value)
        return serializeArray(fake(items) as Value[], bounds)
      } catch {
        return faker.computed(value, { kind: 'string' }, sent) as string
      }
    }
    if (type.kind === 'range') {
      try {
        const { multi, ranges } = parseRanges(value)
        // Each bound faked as the range's subtype, in the field's domain; put back in order, as a range is.
        const faked = ranges.map((r): Range | 'empty' => {
          if (r === 'empty') return r
          const [lower, upper] = fake([r.lower, r.upper]) as (string | null)[]
          return lower != null && upper != null && after(lower, upper, type.of.kind) ? { ...r, lower: upper, upper: lower } : { ...r, lower: lower ?? null, upper: upper ?? null }
        })
        return serializeRanges(multi, faked)
      } catch {
        return faker.computed(value, { kind: 'string' }, sent) as string
      }
    }
    return fake(value) as string | null
  })
}
