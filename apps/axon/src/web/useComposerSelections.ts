import type { AuthoringIntent } from '../contracts/authoring';
import { useCallback, useRef, useState } from 'react';
import { quotePrompt, validQuotes, validQuoteAnchors } from '../contracts/quotes';
import type { AgentInfo, ComposerSelection, SkillInfo, QuoteReference, QuoteAnchor } from '../contracts/index';
import { useApi } from './api';
import type { AnnotationSelection } from '../contracts/annotations';
import { isAnnotationSelection } from './annotations/helpers';
import type { ContextRef } from '../contracts/context';
import type { ConnectorReference } from '../contracts/connectors';
import { isRef, refKey } from './situation/evidence';

export type DraftAuthoringIntent = AuthoringIntent & { targetName?: string };
export const isManagementSkill = (id?: string) => id === 'expert-manager' || id === 'skill-creator';
export type DraftAgent = AgentInfo & { displayName?: string };
export const maxComposerAgents = 32;
export interface DraftSelection { quoteAnchors?: QuoteAnchor[]; quotes?: QuoteReference[]; connectorRefs?: ConnectorReference[]; authoring?: DraftAuthoringIntent; skill?: SkillInfo; agents?: DraftAgent[]; contextRefs?: ContextRef[]; annotationRefs?: AnnotationSelection[] }
type SelectionMap = Record<string, DraftSelection>;
function cleanConnectorRefs(refs: unknown[]): ConnectorReference[] {
  const validId = (id: unknown) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(id);
  const selected = new Map<string, ConnectorReference>();
  for (const ref of refs) {
    if (!ref || typeof ref !== 'object') continue;
    const { connectorId, revisionId, name } = ref as ConnectorReference;
    if (!validId(connectorId) || !validId(revisionId) || typeof name !== 'string' || !name.length || name.length > 128) continue;
    if (!selected.has(connectorId)) selected.set(connectorId, { connectorId, revisionId, name });
    if (selected.size === 8) break;
  }
  return [...selected.values()];
}

function cleanAgents(refs: unknown[]): DraftAgent[] {
  const selected = new Map<string, DraftAgent>();
  for (const entry of refs) {
    if (!entry || typeof entry !== 'object') continue;
    const { name, description, hash, displayName } = entry as Partial<DraftAgent>;
    if (typeof name !== 'string' || !name || typeof description !== 'string' || typeof hash !== 'string' || !hash) continue;
    if (!selected.has(name)) selected.set(name, { name, description, hash, ...(typeof displayName === 'string' && displayName ? { displayName } : {}) });
    if (selected.size === maxComposerAgents) break;
  }
  return [...selected.values()];
}
export function hasIntent(text: string, value?: DraftSelection) {
  return Boolean(text.trim() || value?.quotes?.some(item => item.comment?.trim()));
}

export function quoteLimitError(text: string, inputs: ComposerSelection, reconnect: boolean): string {
  if (!inputs.quotes?.length) return '';
  if (Array.from(quotePrompt(text.trim(), inputs.quotes)).length > 16_000)
    return '消息正文与批注合计过长，请缩短至 16000 字符以内（含批注编号）。';
  // Reserve exactly the UTF-8 footprint of the receipt UUID before consuming the draft.
  const payload = { text, ...inputs, ...(reconnect ? { submissionId: '0'.repeat(36) } : {}) };
  return new TextEncoder().encode(JSON.stringify(payload)).byteLength > 128 * 1024
    ? '消息超过 128 KiB，请缩短引用或减少附件后重试。' : '';
}

export function hasSelections(value?: DraftSelection): boolean {
  return Boolean(value?.quotes?.length || value?.connectorRefs?.length || value?.authoring || value?.skill || value?.agents?.length || value?.contextRefs?.length || value?.annotationRefs?.length);
}
function loadComposerSelections(key: string): SelectionMap {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item && typeof item === 'object').map(([id, item]) => {
      const { quotes, quoteAnchors, skill, agent, agents, contextRefs, annotationRefs, authoring, connectorRefs } = item as DraftSelection & { agent?: AgentInfo };
      const restoredAgents = cleanAgents(Array.isArray(agents) ? agents : [agent]);
      return [id, {
        ...(validQuotes(quotes) ? { quotes, ...(validQuoteAnchors(quoteAnchors, quotes) ? { quoteAnchors } : {}) } : {}),
        // Legacy connectorIds were session preferences and do not opt in the next draft.
        ...(Array.isArray(connectorRefs) ? { connectorRefs: cleanConnectorRefs(connectorRefs) } : {}),
        ...(authoring && ['expert', 'skill'].includes(authoring.kind) && (authoring.targetId === undefined || typeof authoring.targetId === 'string') ? { authoring: { ...authoring, targetName: typeof authoring.targetName === 'string' ? authoring.targetName : undefined } } : {}),
        ...(Array.isArray(annotationRefs) ? {annotationRefs:annotationRefs.filter(isAnnotationSelection).slice(0,20)} : {}),
        ...(Array.isArray(contextRefs) ? {contextRefs: contextRefs.filter(isRef).slice(0,20)} : {}),
        ...(skill && ['id', 'name', 'description', 'version', 'hash'].every(key => typeof skill[key as keyof SkillInfo] === 'string') ? { skill } : {}),
        ...(restoredAgents.length ? { agents: restoredAgents } : {}),
      }];
    }));
  } catch { return {}; }
}
function save(key: string, value: SelectionMap) { try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* Keep in-memory editing usable. */ } }
export function selectionInput(value: DraftSelection): ComposerSelection {
  return { ...(value.quotes?.length ? { quotes: value.quotes, ...(value.quoteAnchors ? {quoteAnchors: value.quoteAnchors} : {}) } : {}), ...(value.connectorRefs?.length ? { connectorIds: value.connectorRefs.map(ref => ref.connectorId) } : {}), ...(value.authoring?.targetId && value.skill?.id === (value.authoring.kind === 'expert' ? 'expert-manager' : 'skill-creator') ? { authoring: { kind: value.authoring.kind, targetId: value.authoring.targetId, baseline: value.authoring.baseline } } : {}), ...(value.annotationRefs?.length ? {annotationRefs:value.annotationRefs} : {}), ...(value.contextRefs?.length ? {contextRefs:value.contextRefs} : {}), ...(value.skill ? { skill: { id: value.skill.id, hash: value.skill.hash, ...(value.skill.revisionId ? { revisionId: value.skill.revisionId, packageDigest: value.skill.packageDigest } : {}) } } : {}), ...(value.agents?.length ? { agents: value.agents.map(({ name, hash }) => ({ name, hash })) } : {}) };
}
export function useComposerSelections() {
  const { storageKey } = useApi();
  const key = storageKey('axon.composer-selections');
  const sentKey = storageKey('axon.submitted-selections');
  const recoveryKey = storageKey('axon.recoverable-selections');
  const [all, setAll] = useState(() => loadComposerSelections(key));
  const current = useRef(all);
  const submitted = useRef(loadComposerSelections(sentKey));
  const [recovery, setRecovery] = useState(() => loadComposerSelections(recoveryKey));
  const recoverable = useRef(recovery);
  const update = useCallback((fn: (value: SelectionMap) => SelectionMap) => {
    current.current = fn(current.current); setAll(current.current); save(key, current.current);
  }, [key, setAll]);
  const appendWebQuote = useCallback((owner: string, host: string, text: string) => {
    const quote: QuoteReference = { source: { type: 'web', host }, text };
    if (!validQuotes([quote])) return false;
    // Read the latest array for back-to-back deliveries. Appending preserves anchor indices.
    update(old => ({ ...old, [owner]: { ...old[owner], quotes: [...(old[owner]?.quotes ?? []), quote] } }));
    return true;
  }, [update]);
  const setQuotes = useCallback((owner: string, quotes: QuoteReference[], quoteAnchors?: QuoteAnchor[]) => {
    update(old => ({ ...old, [owner]: { ...old[owner], quotes: quotes.length ? quotes : undefined, quoteAnchors: quoteAnchors?.length ? quoteAnchors : undefined } }));
  }, [update]);
  const setSkill = useCallback((owner: string, skill?: SkillInfo) => {
    update(old => ({ ...old, [owner]: { ...old[owner], skill, authoring: undefined } }));
  }, [update]);
  const setAgents = useCallback((owner: string, agents: DraftAgent[]) => {
    update(old => ({ ...old, [owner]: { ...old[owner], agents: cleanAgents(agents) } }));
  }, [update]);
  const setAuthoring = useCallback((owner: string, authoring?: DraftAuthoringIntent) => update(old => ({ ...old, [owner]: { ...old[owner], authoring } })), [update]);
  const setContextRefs = useCallback((owner: string, refs: ContextRef[]) => update(old => ({...old,[owner]:{...old[owner],contextRefs:[...new Map(refs.map(ref=>[refKey(ref),ref])).values()].slice(0,20)}})),[update]);
  const setAnnotationRefs = useCallback((owner:string,refs:AnnotationSelection[])=>update(old=>({...old,[owner]:{...old[owner],annotationRefs:[...new Map(refs.map(ref=>[JSON.stringify(ref),ref])).values()]}})),[update]);
  const setConnectorRefs = useCallback((owner: string, refs: ConnectorReference[]) => update(old => ({ ...old, [owner]: { ...old[owner], connectorRefs: refs.length ? cleanConnectorRefs(refs) : undefined } })), [update]);
  const move = useCallback((from: string, to: string) => update(old => ({ ...old, [to]: { ...old[from], ...old[to] }, [from]: {} })), [update]);
  const clearSubmitted = useCallback((owner: string) => {
    submitted.current = { ...submitted.current, [owner]: {} }; save(sentKey, submitted.current);
    recoverable.current = { ...recoverable.current, [owner]: {} }; save(recoveryKey, recoverable.current); setRecovery(recoverable.current);
  }, [sentKey, recoveryKey, setRecovery]);
  const consume = useCallback((owner: string, value: DraftSelection) => {
    submitted.current = { ...submitted.current, [owner]: value }; save(sentKey, submitted.current);
    recoverable.current = { ...recoverable.current, [owner]: {} }; save(recoveryKey, recoverable.current); setRecovery(recoverable.current);
    update(old => ({ ...old, [owner]: {
      ...(old[owner]?.quotes !== value.quotes ? { quotes: old[owner]?.quotes, quoteAnchors: old[owner]?.quoteAnchors } : {}),
      ...(old[owner]?.connectorRefs !== value.connectorRefs ? { connectorRefs: old[owner]?.connectorRefs } : {}),
      ...(old[owner]?.authoring !== value.authoring ? {authoring: old[owner]?.authoring} : {}),
      ...(old[owner]?.annotationRefs !== value.annotationRefs ? {annotationRefs:old[owner]?.annotationRefs} : {}),
      ...(old[owner]?.contextRefs !== value.contextRefs ? {contextRefs:old[owner]?.contextRefs} : {}),
      ...(old[owner]?.skill !== value.skill ? { skill: old[owner]?.skill } : {}),
      ...(old[owner]?.agents !== value.agents ? { agents: old[owner]?.agents } : {}),
    } }));
  }, [sentKey, recoveryKey, update, setRecovery]);
  const recover = useCallback((owner: string, allowAutomatic: boolean) => {
    const value = submitted.current[owner];
    if (!hasSelections(value)) return;
    // Restore automatically only into empty slots; keep the original choice for
    // the existing explicit recovery action when a newer draft already exists.
    recoverable.current = { ...recoverable.current, [owner]: value }; save(recoveryKey, recoverable.current); setRecovery(recoverable.current);
    if (allowAutomatic) update(old => ({ ...old, [owner]: hasSelections(old[owner]) ? old[owner] : { ...value } }));
    submitted.current = { ...submitted.current, [owner]: {} }; save(sentKey, submitted.current);
  }, [recoveryKey, sentKey, update, setRecovery]);
  const restore = useCallback((owner: string) => {
    const recovered = recoverable.current[owner];
    update(old => ({ ...old, [owner]: { ...(hasSelections(recovered) ? recovered : submitted.current[owner]) } }));
  }, [update]);
  return { all, recovery, appendWebQuote, setQuotes, setSkill, setAgents, setAuthoring, setContextRefs, setAnnotationRefs, setConnectorRefs, move, consume, recover, restore, clearSubmitted, current: (owner: string) => current.current[owner] || {} };
}
