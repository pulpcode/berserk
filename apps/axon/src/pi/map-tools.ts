import { guardedTool, safetyTraits, type GuardedTool } from './guarded-tools.js';
import type { SessionManager } from '@earendil-works/pi-coding-agent';
import type { AnnotationService } from '../annotations/service.js';
import type { ContextService } from '../context/service.js';
import { annotationTools } from './annotation-tools.js';
import { resolveAnnotationReference } from './composer-input.js';
import { spatialTools } from './spatial-tools.js';
import { taskResourceTools } from './task-resource-tools.js';

type ForegroundScope = Parameters<typeof spatialTools>[3] & { workspaceId: string };

export function foregroundMapTools(annotations: AnnotationService, context: ContextService | undefined,
  view: SessionManager, scope: ForegroundScope, includeResources: boolean): GuardedTool[] {
  return [
    ...annotationTools(annotations, {
      ...scope,
      resolveReference: reference => resolveAnnotationReference(view.getBranch(), scope.workspaceId, scope.sessionId, reference),
    }),
    ...spatialTools(annotations, context, view, scope),
    ...(includeResources ? taskResourceTools(annotations, context, view, scope) : []),
  ].map(definition => guardedTool(definition,{traits:safetyTraits(['annotation_action','annotation_from_source','annotation_from_analysis'].includes(definition.name) ? 'R1_WORKSPACE_WRITE' : 'R0_READ')}));
}
