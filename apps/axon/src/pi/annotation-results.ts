import type { AnnotationReadInput } from '../contracts/annotations.js';
import { ANNOTATION_MODEL_FORMAT, ANNOTATION_EXPLAINED_MODEL_FORMAT, annotationReadMeaning, annotationReceiptMeaning, extractAnnotationResult, projectAnnotationResult } from '../contracts/annotation-results.js';
import { isMapTool } from './annotation-state.js';

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export function annotationToolResult(actual: unknown, toolName: string, query?: Partial<AnnotationReadInput> & {mode?: string}) {
  const data = projectAnnotationResult(actual);
  if (object(data) && object(data.objects) && (query?.mode === 'read' || query?.mode === 'draft')) {
    data.query = Object.fromEntries(['objectIds','objectNames','layerIds','layerNames','fields'].filter(key => query[key as keyof typeof query] !== undefined).map(key => [key, structuredClone(query[key as keyof typeof query])]));
  }
  const replayed = object(actual) && actual.replayed === true;
  const annotationResult = extractAnnotationResult({annotationResult:{schemaVersion:1,origin:toolName === 'annotation_read' ? 'receipt_read' : replayed ? 'replay' : 'write',receipt:actual}}, toolName);
  const meaning=annotationResult ? annotationReceiptMeaning(annotationResult.origin)
    :toolName==='annotation_read' && (query?.mode==='read' || query?.mode==='draft') ? annotationReadMeaning(actual,query) : undefined;
  return {content:[{type:'text' as const,text:JSON.stringify(meaning ? {format:ANNOTATION_EXPLAINED_MODEL_FORMAT,data,meaning} : {format:ANNOTATION_MODEL_FORMAT,data})}],details:annotationResult ? {annotationResult} : {}};
}

export function isMapResultTool(name: string) {
  return isMapTool(name) || name === 'spatial_analyze' || name === 'analysis_task_candidates' || name === 'task_resource_query';
}

/** Changed delivery cannot retain a successful structured receipt. */
export function rejectedMapResultDetails(name: string, wasError: boolean, original: unknown) {
  const details = object(original) ? original : {};
  switch (name) {
    case 'task_resource_query':
      return { resourceResult: null, resourceRejected: !wasError || Boolean(details.resourceResult) };
    case 'spatial_analyze':
      return { spatialResult: null, spatialRejected: !wasError || Boolean(details.spatialResult) };
    case 'analysis_task_candidates':
      return { taskDiscovery: null, taskDiscoveryRejected: !wasError || Boolean(details.taskDiscovery) };
    default:
      if (name.startsWith('annotation_')) return { annotationResult: null };
  }
}
