import React from 'react';
import { SessionActivityIndicator } from '@/components/session/SessionActivityIndicator';
import { cn } from '@/lib/utils';
import type { SessionNode } from '../types';
import { useI18n } from '@/lib/i18n';
import { PendingRequestIcon } from '@/components/session/PendingRequestIcon';
import { useCollapsedSessionActivityState, type CollapsedActivityState } from './collapsedActivityState';
import { RowMarkTooltip } from './RowMarkTooltip';

export function CollapsedActivityIndicator({
  state,
  className,
}: {
  state: Exclude<CollapsedActivityState, null>;
  className?: string;
}): React.ReactNode {
  const { t } = useI18n();
  const leadActivity = state === 'lead-active' ? 'active' : state === 'lead-failed' ? 'failed' : state === 'lead-unread' ? 'unread' : null;
  if (leadActivity) {
    return (
      <span className={cn('inline-flex shrink-0 items-center gap-1', className)}>
        <CollapsedActivityIndicator state="lead" />
        <CollapsedActivityIndicator state={leadActivity} />
      </span>
    );
  }
  if (state === 'permission' || state === 'form' || state === 'lead') {
    const label = state === 'permission'
      ? t('sessions.sidebar.session.status.permissionRequired')
      : state === 'form' ? t('sessions.sidebar.session.status.questionPending') : t('chat.leadDigest.needsYou');
    return (
      <RowMarkTooltip label={label}>
        <span
          className={cn('inline-flex shrink-0 items-center text-status-warning', className)}
          aria-label={label}
        >
          <PendingRequestIcon kind={state === 'permission' ? 'permission' : 'form'} />
        </span>
      </RowMarkTooltip>
    );
  }
  return (
    <SessionActivityIndicator
      state={state === 'active' ? 'running' : state === 'failed' ? 'failed' : 'unread'}
      className={className}
      tooltip
    />
  );
}

export const CollapsedSessionActivityIndicator: React.FC<{
  nodes: readonly SessionNode[];
  blockingSessionIds?: readonly string[];
}> = ({ nodes, blockingSessionIds }) => {
  const resolved = useCollapsedSessionActivityState({ nodes, blockingSessionIds });
  if (!resolved) return null;
  return <CollapsedActivityIndicator state={resolved} />;
};
