import { datasetChartConfig, prepareDatasetChart, type ChartConfig } from './dataset-chart.js';
import { resultDatasetValid, type ResultDatasetV1 } from './result-dataset.js';
import type { FileRef } from './files.js';

export const inlineSourceKinds = ['user_provided', 'demo', 'estimate', 'context_summary'] as const;
export type InlineSourceKind = (typeof inlineSourceKinds)[number];
export type UiRenderData = { resultRef: string } | { dataset: ResultDatasetV1; sourceKind: InlineSourceKind };
export type UiRenderLeaf =
  | { id: string; type: 'ResourceMetrics' | 'ResourceBar'; resultRef: string }
  | { id: string; type: 'ResourceResultView'; resultRef: string; section: 'sources' | 'details' }
  | { id: string; type: 'ResultTable'; data: UiRenderData; title?: string }
  | { id: string; type: 'ChartView'; data: UiRenderData; config: ChartConfig; title?: string };

/** Reachable leaves in reading order. Referenced receipts never duplicate their rows here. */
export interface UiRenderArtifact {
  schemaVersion: 1;
  root: string;
  title?: string;
  components: UiRenderLeaf[];
}

export interface UiRenderEvidence {
  resource: (ref: string) => boolean;
  dataset: (ref: string) => ResultDatasetV1 | undefined;
  attachments?: ReadonlyArray<Pick<FileRef, 'name' | 'path'>>;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function only(obj: Record<string, unknown>, keys: string[]) {
  return Object.keys(obj).every(key => keys.includes(key));
}
function text(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= limit;
}
function validData(value: unknown): value is UiRenderData {
  if (!record(value)) return false;
  if ('resultRef' in value) return only(value, ['resultRef']) && text(value.resultRef, 500);
  return only(value, ['sourceKind', 'dataset']) && inlineSourceKinds.some(kind => kind === value.sourceKind)
    && resultDatasetValid(value.dataset);
}
function validLeaf(value: unknown): value is UiRenderLeaf {
  if (!record(value) || !text(value.id, 40)) return false;
  switch (value.type) {
    case 'ResourceMetrics':
    case 'ResourceBar':
      return only(value, ['id', 'type', 'resultRef']) && text(value.resultRef, 500);
    case 'ResourceResultView':
      return only(value, ['id', 'type', 'resultRef', 'section']) && text(value.resultRef, 500)
        && (value.section === 'sources' || value.section === 'details');
    case 'ChartView':
    case 'ResultTable': {
      if (!validData(value.data) || (value.title !== undefined && !text(value.title, 120))) return false;
      if (value.type === 'ResultTable') return only(value, ['id', 'type', 'data', 'title']);
      if (!only(value, ['id', 'type', 'data', 'title', 'config']) || !record(value.config)) return false;
      const config = datasetChartConfig(value.config);
      if (!config) return false;
      return 'dataset' in value.data ? typeof prepareDatasetChart(value.data.dataset, config) !== 'string' : !config.categoryAxis;
    }
    default: return false;
  }
}

/** Structural guard at the native receipt boundary. Callers separately verify identity/digest and live access. */
export function isUiRenderArtifact(value: unknown): value is UiRenderArtifact {
  return record(value) && only(value, ['schemaVersion', 'root', 'title', 'components']) && value.schemaVersion === 1
    && text(value.root, 40) && (value.title === undefined || text(value.title, 120))
    && Array.isArray(value.components) && value.components.length > 0 && value.components.length <= 16
    && value.components.every(validLeaf) && new Set(value.components.map(node => node.id)).size === value.components.length
    && value.components.filter(node => node.type === 'ResourceResultView').length <= 1;
}
