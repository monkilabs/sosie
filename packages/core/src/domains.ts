import { FORMATS, formatByName, PERSONAL, type Format } from './fake/formats.js'
import type { Rules } from './rules.js'
import type { Entity, Field, FieldType, Schema } from './source.js'

/** How a field's values are faked. */
export interface FieldPlan {
  /** The set of real values that share fakes; null when the field passes. */
  domain: string | null
  format?: Format
  /** Whether a fake names one real value in its domain. */
  unique: boolean
  /** The type fakes are drawn for: a foreign key's fakes are drawn as its key's. */
  type?: FieldType
  /** The upstream's own words, not values: `sosie scan` does not look for them. */
  words?: boolean
  /** Text here may be an ObjectId, kept so: it then fakes as the ObjectId does. See planFor. */
  ids?: boolean
}

const PASS: FieldPlan = { domain: null, unique: false }
/** An ObjectId names one document of one collection, wherever it is held: every field that holds one shares one domain. */
const OBJECT_ID: FieldPlan = { domain: 'objectid', unique: true, type: { kind: 'objectid' } }

/** A field's plan for one value of it. */
export const planFor = (plan: FieldPlan, value: unknown): FieldPlan => (plan.ids && typeof value === 'string' && /^[0-9a-f]{24}$/.test(value) ? OBJECT_ID : plan)

/**
 * Which domain each field's values fake in:
 * 1. listed under `pass`: none, the value passes;
 * 2. it shares another field's values, by the upstream's word or sosie.yml's: that field's domain, so orders.user_id
 *    fakes like users.id;
 * 3. its format is personal: the format's domain, so one person's email is one fake everywhere;
 * 4. otherwise its own id.
 * Fields a source learns as values come (an API without a schema) are planned the same way, when first met.
 */
export function planner(schema: Schema, rules: Rules): (field: Field) => FieldPlan {
  const known = new Map<string, { field: Field; entity: Entity }>()
  for (const entity of schema.entities) for (const field of entity.fields) known.set(field.id, { field, entity })
  const entityOf = (id: string) => id.slice(0, id.lastIndexOf('.'))
  const passes = (id: string) => rules.pass.has(id) || rules.pass.has(`${entityOf(id)}.*`)

  const shares = (field: Field) => rules.references.get(field.id) ?? field.references
  /** The fields sosie.yml says others hold the values of: as text, perhaps, where the field itself holds ObjectIds. */
  const shared = new Set(rules.references.values())

  const plans = new Map<string, FieldPlan>()
  const resolve = (field: Field, entity: Pick<Entity, 'name'>, seen: Set<string>, learned: boolean): FieldPlan => {
    const cached = plans.get(field.id)
    if (cached) return cached
    const plan = decide(field, entity, seen, learned)
    plans.set(field.id, plan)
    return plan
  }
  const decide = (field: Field, entity: Pick<Entity, 'name'>, seen: Set<string>, learned: boolean): FieldPlan => {
    let plan: FieldPlan
    if (passes(field.id)) plan = PASS
    // A reference to a document (orders.userId) is the fake of its _id.
    else if (field.type.kind === 'objectid') plan = OBJECT_ID
    else if (shares(field) && !seen.has(shares(field)!)) {
      const reference = shares(field)!
      const target = known.get(reference)
      const through = new Set(seen).add(field.id)
      plan = target
        ? resolve(target.field, target.entity, through, false)
        : // Not met yet, in a source that learns its fields: planned from its id, as it will be once met, so both fake
          // alike whichever comes first. Not kept for it: its type is a guess, from the values the two share.
          decide({ id: reference, name: reference.slice(entityOf(reference).length + 1), type: field.type }, { name: entityOf(reference) }, through, true)
      // A guess from a name may be wrong, and only `pass` says what passes: neither lets a value pass.
      if ((field.guessed || rules.references.has(field.id)) && plan.domain === null) plan = { domain: reference, unique: true }
    } else {
      const given = field.format && (FORMATS as readonly string[]).includes(field.format) ? (field.format as Format) : undefined
      const format = rules.format.get(field.id) ?? given ?? (field.type.kind === 'string' ? formatByName(field, entity) : undefined)
      plan =
        format && PERSONAL.has(format)
          ? { domain: `format:${format}`, format, unique: true }
          : // Unique, whatever it holds: of a category's or a rating's few numbers, two on one fake would find the
            // wrong rows by it. A learned field may hold another type next time: its fakes are drawn for the value's own type.
            {
              domain: field.id,
              unique: true,
              ...(!learned && { type: field.type }),
              ...(format && { format }),
              ...(field.words && { words: true }),
              ...(learned && shared.has(field.id) && { ids: true }),
            }
    }
    return plan
  }
  for (const { field, entity } of known.values()) resolve(field, entity, new Set([field.id]), false)
  return (field) => plans.get(field.id) ?? resolve(field, { name: entityOf(field.id) }, new Set([field.id]), true)
}

/** The plan of every field in the schema. */
export function planFields(schema: Schema, rules: Rules): Map<string, FieldPlan> {
  const plan = planner(schema, rules)
  return new Map(schema.entities.flatMap((e) => e.fields.map((f) => [f.id, plan(f)] as const)))
}

/** The schema with the references sosie.yml gives, for `describe`: an agent then knows which fields join. */
export function withReferences(schema: Schema, rules: Pick<Rules, 'references'>): Schema {
  if (!rules.references.size) return schema
  return {
    entities: schema.entities.map((entity) => ({
      ...entity,
      fields: entity.fields.map((field) => {
        const references = rules.references.get(field.id)
        return references ? { ...field, references } : field
      }),
    })),
  }
}
