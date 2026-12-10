// Hooks Flow into the app's live event socket (src/store/events.ts): the one small connection point.
import { useEffect } from 'react';
import { get } from '../api.ts';
import { useStore } from '../store.ts';
import { setFlowListener } from '../store/events.ts';
import type { FlowVersion } from '../../shared/flow.ts';
import { onFlowEvent, refetch, useFlow } from './store.ts';

/** While Flow is mounted: refetch the open graph when its version moves, and after a missed-events resync. */
export function useFlowEvents() {
  useEffect(() => {
    setFlowListener((ev) => {
      if (ev.type === 'resync') {
        const gid = useFlow.getState().full?.graph.id;
        if (gid) void refetch(gid);
        return;
      }
      onFlowEvent(ev);
    });
    return () => setFlowListener(null);
  }, []);
}

/** Fallback while the events socket is down: look at the cheap /version endpoint every 30 s. */
export function useFlowPoll() {
  const online = useStore((s) => s.online);
  useEffect(() => {
    if (online) return;
    const t = setInterval(() => {
      const cur = useFlow.getState().full?.graph;
      if (!cur) return;
      get<FlowVersion>(`/flow/graphs/${cur.id}/version`)
        .then((v) => onFlowEvent({ workspaceId: cur.workspaceId, graphId: cur.id, version: v.version, layoutVersion: v.layoutVersion }))
        .catch(() => {});
    }, 30_000);
    return () => clearInterval(t);
  }, [online]);
}
