import { expect, test } from 'bun:test';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useLeadOverviewRequest } from './leadOverviewRequest';

test('question requests are distinct per click and cannot reopen another lead after a session switch', () => {
  const original = useSessionUIStore.getState();
  try {
    useSessionUIStore.setState({ currentSessionId: 'lead-a', currentSessionDirectory: '/project' });
    const store = useLeadOverviewRequest.getState();
    store.openQuestions('lead-a', '/project');
    const first = useLeadOverviewRequest.getState().request;
    if (!first) throw new Error('Missing question request');
    store.acknowledge('panel', first.nonce);
    store.acknowledge('scope', first.nonce);
    expect(useLeadOverviewRequest.getState()).toMatchObject({ panelAck: first.nonce, scopeAck: first.nonce });
    store.openQuestions('lead-a', '/project');
    const second = useLeadOverviewRequest.getState().request;
    expect(second?.nonce).toBeGreaterThan(first.nonce);
    useSessionUIStore.setState({ currentSessionId: 'lead-b', currentSessionDirectory: '/other' });
    expect(useLeadOverviewRequest.getState().request).toBeNull();
    useSessionUIStore.setState({ currentSessionId: 'lead-a', currentSessionDirectory: '/project' });
    expect(useLeadOverviewRequest.getState().request).toBeNull();
  } finally {
    useLeadOverviewRequest.getState().cancel();
    useSessionUIStore.setState(original, true);
  }
});
