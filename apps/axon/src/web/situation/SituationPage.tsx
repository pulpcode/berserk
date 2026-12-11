import { lazy, Suspense } from 'react';
import type { TaskSpace } from '../../contracts/access';
import type { AnnotationSelection } from '../../contracts/annotations';
import type { AnnotationWorkspaceProps } from '../annotations/AnnotationWorkspace';
import { isAnnotationSelection } from '../annotations/helpers';
import { LoadingIndicator } from '../LoadingIndicator';
import { parseMapHref, type MapReference } from './evidence';

const AnnotationWorkspace = lazy(() => import('../annotations/AnnotationWorkspace'));
const SituationView = lazy(() => import('./SituationView'));

type SituationRoute =
  | { kind: 'task'; taskId: string; sessionId?: string; initial?: AnnotationSelection }
  | { kind: 'global'; search: string; initial?: MapReference };

export function readSituationRoute({ pathname, search }: Pick<Location, 'pathname' | 'search'>, canCollaborate: boolean): SituationRoute {
  const params = new URLSearchParams(search);
  const taskId = params.get('taskId');
  if (!canCollaborate || !taskId) {
    return { kind: 'global', search, initial: parseMapHref(pathname + search) };
  }

  let initial: AnnotationSelection | undefined;
  const raw = params.get('annotationRef');
  if (raw) {
    try {
      const value: unknown = JSON.parse(raw);
      if (isAnnotationSelection(value)) initial = value;
    } catch { /* Invalid URL references confer no authority. */ }
  }
  return { kind: 'task', taskId, sessionId: params.get('sessionId') || undefined, initial };
}

interface SituationPageProps extends Pick<AnnotationWorkspaceProps, 'reference' | 'sourceReference' | 'derive' | 'openSession'> {
  route: SituationRoute;
  tasks: TaskSpace[];
  routeRevision: number;
  readOnly: boolean;
  toolbarTarget: HTMLElement | null;
  openTask: (taskId: string) => void;
}

export function SituationPage({ route, tasks, routeRevision, readOnly, toolbarTarget, openTask, reference, sourceReference, derive, openSession }: SituationPageProps) {
  const task = route.kind === 'task' ? tasks.find(item => item.id === route.taskId) : undefined;
  return <Suspense fallback={<LoadingIndicator label="正在加载态势地图…"/>}>
    {route.kind === 'task'
      ? <AnnotationWorkspace key={`${route.taskId}:${route.sessionId || ''}`}
          taskId={route.taskId} sessionId={route.sessionId} initial={route.initial}
          taskTitle={task?.title} taskContext={task?.context}
          archived={Boolean(task?.readOnly || task?.state === 'archived')}
          openTask={() => openTask(route.taskId)} reference={reference}
          sourceReference={sourceReference} derive={derive} openSession={openSession}
        />
      : <SituationView key={`${routeRevision}:${route.search}`} initial={route.initial}
          readOnly={readOnly} toolbarTarget={toolbarTarget} reference={sourceReference}
        />}
  </Suspense>;
}
