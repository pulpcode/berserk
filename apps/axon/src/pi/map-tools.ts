import type { SessionManager, ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { AnnotationService } from '../annotations/service.js';
import type { ContextService } from '../context/service.js';
import { annotationTools } from './annotation-tools.js';
import { resolveAnnotationReference } from './composer-input.js';
import { spatialTools } from './spatial-tools.js';
import { taskResourceTools } from './task-resource-tools.js';

type ForegroundScope = Parameters<typeof spatialTools>[3] & { workspaceId: string };

export function foregroundMapTools(annotations: AnnotationService, context: ContextService | undefined,
  view: SessionManager, scope: ForegroundScope, includeResources: boolean): ToolDefinition[] {
  return [
    ...annotationTools(annotations, {
      ...scope,
      resolveReference: reference => resolveAnnotationReference(view.getBranch(), scope.workspaceId, scope.sessionId, reference),
    }),
    ...spatialTools(annotations, context, view, scope),
    ...(includeResources ? taskResourceTools(annotations, context, view, scope) : []),
  ];
}
