import { useEffect, useMemo, useState } from 'react';
import type { DelegatableAgent } from '../contracts/index';
import { delegatableAgentsPath, useApi } from './api';

const empty: DelegatableAgent[] = [];

export function useDelegatableAgents(sessionId?: string) {
  const { api } = useApi();
  const [revision, retry] = useState(0);
  const request = useMemo(() => ({ api, sessionId }), [api, sessionId]);
  const [result, setResult] = useState<{ request: typeof request; revision: number; agents: DelegatableAgent[]; error?: string }>();
  useEffect(() => {
    const { api, sessionId } = request;
    if (!sessionId) return;
    let current = true;
    void api<DelegatableAgent[]>(delegatableAgentsPath(sessionId)).then(agents => {
      if (!Array.isArray(agents)) throw new Error('子专家目录的响应格式无效。');
      if (current) setResult({ request, revision, agents });
    }).catch(error => {
      if (current) setResult({ request, revision, agents: empty, error: error instanceof Error ? error.message : '子专家目录读取失败。' });
    });
    return () => { current = false; };
  }, [request, revision]);
  const owned = result?.request === request ? result : undefined;
  return { agents: owned?.agents ?? empty, error: owned?.error, loading: Boolean(sessionId && owned?.revision !== revision), retry: () => retry(n => n + 1) };
}
