import { validateToolArguments } from '@earendil-works/pi-ai';
import { Type, type Static, type TObject, type TSchema } from 'typebox';
import { Check } from 'typebox/value';
import { RequestError } from '../contracts/errors.js';

type Schema = Record<string, unknown>;
interface Branch {
  properties: Record<string, { const?: unknown; description?: string }>;
  required?: readonly string[];
}

/** Pi's Messages adapter keeps only top-level properties and required. Put all
 * model-visible fields there, deriving them from the same variants we execute. */
export function branchedTool<S extends TSchema & { anyOf: readonly TObject[] }>(schema: S, discriminator: string) {
  const branches: readonly Branch[] = schema.anyOf;
  const definitions = (schema as { $defs?: Record<string, Schema> }).$defs ?? {};
  // Anchor shared types at their first concrete property. Both transports keep
  // these JSON pointers, including when Messages drops root-level $defs.
  const anchors = new Map<string, string>();
  function expand(value: unknown, path: string): unknown {
    if (Array.isArray(value)) return value.map((item, index) => expand(item, path + '/' + index));
    if (!value || typeof value !== 'object') return value;
    const { $ref, ...fields } = value as Schema;
    if (typeof $ref === 'string') {
      const target = $ref.startsWith('#/$defs/') && definitions[$ref.slice('#/$defs/'.length)];
      if (!target) throw new Error(`Unknown tool schema reference: ${$ref}`);
      const existing = anchors.get($ref);
      if (existing) return { $ref: existing, ...fields };
      anchors.set($ref, path);
      return expand({ ...target, ...fields }, path);
    }
    return Object.fromEntries(Object.entries(fields).map(([key, item]) => [key, expand(item, path + '/' + key)]));
  }

  const modes = new Set<string>();
  const fields = new Map<string, { shapes: Map<string, Schema>; uses: Map<string, Set<string>> }>();
  for (const branch of branches) {
    const mode = String(branch.properties[discriminator].const);
    modes.add(mode);
    for (const [key, { description, ...shape }] of Object.entries(branch.properties)) {
      if (key === discriminator) continue;
      const field = fields.get(key) ?? { shapes: new Map<string, Schema>(), uses: new Map<string, Set<string>>() };
      field.shapes.set(JSON.stringify(shape), shape);
      const note = typeof description === 'string' ? description : '';
      const uses = field.uses.get(note) ?? new Set<string>();
      uses.add(`${mode} ${branch.required?.includes(key) ? '必填' : '可选'}`);
      field.uses.set(note, uses);
      fields.set(key, field);
    }
  }
  const properties: Record<string, Schema> = { [discriminator]: { type: 'string', enum: [...modes] } };
  for (const [key, field] of fields) {
    const shapes = [...field.shapes.values()];
    const shape = shapes.length === 1 ? shapes[0] : { anyOf: shapes };
    const description = [...field.uses].map(([note, uses]) => [...uses].join('、') + (note ? '，' + note : '')).join('；');
    properties[key] = expand({ ...shape, description }, '#/properties/' + key) as Schema;
  }
  function invalid(args: unknown) {
    const mode = args && typeof args === 'object' ? (args as Record<string, unknown>)[discriminator] : undefined;
    const options = branches.filter(branch => branch.properties[discriminator].const === mode);
    const hint = options.length ? options.map(branch =>
      `必填 ${branch.required?.join('、')}，可用字段 ${Object.keys(branch.properties).join('、')}`).join(' 或 ')
      : `${discriminator} 可选 ${[...modes].join('、')}`;
    return new RequestError('INVALID_INPUT', `工具参数与操作不匹配。${hint}。`, 400);
  }
  const nativeTool = { name: discriminator, description: '', parameters: schema };
  return {
    definition: {
      parameters: Type.Unsafe<Static<S>>({ type: 'object', properties, required: [discriminator], additionalProperties: false }),
      // Pi drops nulls on optional projected fields. Validate raw calls with the
      // original union first, preserving its conversions and disallowed fields.
      prepareArguments(args: unknown): Static<S> {
        try {
          return validateToolArguments(nativeTool, { type: 'toolCall', name: discriminator, id: '', arguments: args as Record<string, unknown> });
        } catch { throw invalid(args); }
      },
    },
    validate(args: unknown) { if (!Check(schema, args)) throw invalid(args); },
  };
}
