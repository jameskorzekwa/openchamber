import { create } from 'zustand';
import { useSessionUIStore } from '@/sync/session-ui-store';

type LeadOverviewRequest = { sessionId: string; directory: string; nonce: number };

type RequestState = {
  request: LeadOverviewRequest | null;
  panelAck: number;
  scopeAck: number;
  openQuestions: (sessionId: string, directory: string) => void;
  acknowledge: (kind: 'panel' | 'scope', nonce: number) => void;
  cancel: () => void;
};

let nextNonce = 0;

export const useLeadOverviewRequest = create<RequestState>((set) => ({
  request: null,
  panelAck: 0,
  scopeAck: 0,
  openQuestions: (sessionId, directory) => set({ request: { sessionId, directory, nonce: ++nextNonce } }),
  acknowledge: (kind, nonce) => set((state) => state.request?.nonce === nonce ? { [kind === 'panel' ? 'panelAck' : 'scopeAck']: nonce } : state),
  cancel: () => set({ request: null }),
}));

useSessionUIStore.subscribe((state, previous) => {
  if (state.currentSessionId === previous.currentSessionId && state.currentSessionDirectory === previous.currentSessionDirectory) return;
  const request = useLeadOverviewRequest.getState().request;
  if (request && (state.currentSessionId !== request.sessionId || state.currentSessionDirectory !== request.directory)) {
    useLeadOverviewRequest.getState().cancel();
  }
});
