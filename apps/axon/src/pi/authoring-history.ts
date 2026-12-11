import { Type } from 'typebox';
import { Check } from 'typebox/value';
import type { AuthoringConfirmation } from '../contracts/authoring.js';
import { assertProposal } from '../authoring/integrity.js';
const strict = { additionalProperties: false };
const id = Type.String({ minLength: 1, maxLength: 160 });
const uuid = Type.String({ pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' });
const digest = Type.String({ pattern: '^[0-9a-f]{64}$' });
const text = Type.String();
const baseline = Type.Object({ draftRevision: Type.Integer({ minimum: 1 }), digest }, strict);
const candidate = Type.Union([
  Type.Object({ kind: Type.Literal('expert'), content: Type.Object({ name: text, description: text, instructions: text, skillIds: Type.Array(id), skillRefs: Type.Optional(Type.Array(Type.Object({ skillId: id, revisionId: id, packageDigest: digest }, strict))), allowedTools: Type.Array(id) }, strict) }, strict),
  Type.Object({ kind: Type.Literal('skill'), files: Type.Array(Type.Object({ path: text, contentBase64: text }, strict)), requirements: Type.Record(Type.String(), Type.String()) }, strict),
]);
export const authoringConfirmationSchema = Type.Object({ proposal: Type.Object({ schemaVersion: Type.Literal(1), proposalId: uuid, proposalDigest: digest, ownerUserId: id, sessionId: uuid, requestId: uuid, targetId: Type.Optional(id), baseline: Type.Optional(baseline), candidate, before: Type.Optional(candidate), summary: text, createdAt: text }, strict) }, strict);
const expertV2 = Type.Object({kind:Type.Literal('expert'),content:Type.Object({schemaVersion:Type.Literal(2),connectorRequirements:Type.Array(Type.Object({connectorId:id,actions:Type.Array(Type.Object({name:id,contractDigest:digest},strict),{minItems:1,maxItems:128})},strict),{maxItems:8}),name:text,description:text,instructions:text,skillIds:Type.Array(id),skillRefs:Type.Optional(Type.Array(Type.Object({skillId:id,revisionId:id,packageDigest:digest},strict))),allowedTools:Type.Array(id)},strict)},strict);
export const authoringConfirmationSchemaV2 = Type.Object({proposal:Type.Object({...authoringConfirmationSchema.properties.proposal.properties,schemaVersion:Type.Literal(2),candidate:Type.Union([candidate,expertV2]),before:Type.Optional(Type.Union([candidate,expertV2]))},strict)},strict);
const expertV3Content = expertV2.properties.content.properties;
const delegationFields = {
  modes: Type.Optional(Type.Array(Type.Union([Type.Literal('interactive'), Type.Literal('delegated')]), {minItems:1, maxItems:2, uniqueItems:true})),
  maxTurns: Type.Optional(Type.Integer({minimum:1, maximum:50})),
  delegateExperts: Type.Optional(Type.Array(Type.Object({
    expertId: Type.String({pattern:'^[a-z][a-z0-9_-]{0,127}$'}),
    revisionId: Type.Optional(Type.String({pattern:'^rev-[0-9a-f]{64}$'})),
  }, strict), {maxItems:32})),
};
const expertV3 = Type.Object({kind:Type.Literal('expert'), content:Type.Union([
  Type.Object({...candidate.anyOf[0].properties.content.properties, ...delegationFields},strict),
  Type.Object({...expertV3Content, ...delegationFields},strict),
])}, strict);
export const authoringConfirmationSchemaV3 = Type.Object({proposal:Type.Object({
  ...authoringConfirmationSchema.properties.proposal.properties,
  schemaVersion:Type.Literal(3), candidate:expertV3, before:Type.Optional(expertV3),
},strict)},strict);
export function validAuthoringConfirmation(value: unknown, sessionId: string, requestId: string, version = 1): value is AuthoringConfirmation {
  const schema = version === 1 ? authoringConfirmationSchema : version === 2 ? authoringConfirmationSchemaV2 : version === 3 ? authoringConfirmationSchemaV3 : undefined;
  if (!schema || !Check(schema, value)) return false;
  const v = value as AuthoringConfirmation;
  if (version === 2 && !(v.proposal.candidate.kind==='expert' && v.proposal.candidate.content.schemaVersion===2 && (!v.proposal.before || v.proposal.before.kind==='expert'))) return false;
  const proposal = (value as AuthoringConfirmation).proposal;
  if (version === 3) {
    if (Boolean(proposal.before) !== Boolean(proposal.baseline)) return false;
    for (const side of [proposal.before, proposal.candidate]) {
      if (side?.kind === 'expert' && side.content.delegateExperts && new Set(side.content.delegateExperts.map(ref => ref.expertId)).size !== side.content.delegateExperts.length) return false;
    }
  }
  if (proposal.sessionId !== sessionId || proposal.requestId !== requestId || !Number.isFinite(Date.parse(proposal.createdAt))) return false;
  try { assertProposal(proposal, proposal.ownerUserId, proposal.candidate.kind); return true; } catch { return false; }
}
