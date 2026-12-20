import React from 'react';
import { useLeadOverviewRequest } from '@/components/chat/column/leadOverviewRequest';

export const useLeadQuestionPanelRequest = (sessionId: string, directory: string, openOverview: () => void): void => {
  const request = useLeadOverviewRequest((state) => state.request);
  const panelAck = useLeadOverviewRequest((state) => state.panelAck);
  React.useEffect(() => {
    if (!request || request.sessionId !== sessionId || request.directory !== directory || panelAck === request.nonce) return;
    useLeadOverviewRequest.getState().acknowledge('panel', request.nonce);
    openOverview();
  }, [directory, openOverview, panelAck, request, sessionId]);
};

export const useLeadQuestionScopeRequest = (
  sessionId: string,
  directory: string,
  select: (selection: 'overview' | 'questions') => void,
): void => {
  const previousScope = React.useRef({ sessionId, directory });
  React.useEffect(() => {
    if (previousScope.current.sessionId === sessionId && previousScope.current.directory === directory) return;
    previousScope.current = { sessionId, directory };
    select('overview');
  }, [directory, select, sessionId]);
  const request = useLeadOverviewRequest((state) => state.request);
  const scopeAck = useLeadOverviewRequest((state) => state.scopeAck);
  React.useEffect(() => {
    if (!request || request.sessionId !== sessionId || request.directory !== directory || scopeAck === request.nonce) return;
    useLeadOverviewRequest.getState().acknowledge('scope', request.nonce);
    select('questions');
  }, [directory, request, scopeAck, select, sessionId]);
};
