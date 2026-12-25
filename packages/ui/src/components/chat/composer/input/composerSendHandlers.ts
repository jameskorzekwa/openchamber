import type React from 'react';
import { isClaudeRecoveryHeld, readClaudeRecovery } from '@/lib/claudeRecovery';
import type { SubmitOptions } from './chatInputProps';

type Preparations = Map<string | null, { presetText?: string }>;

export type ComposerSendHandlers = {
    preparationsRef: React.RefObject<Preparations>;
    handleSubmitRef: React.RefObject<(options?: SubmitOptions) => Promise<void>>;
    handleQueueMessageRef: React.RefObject<(startedInDraft?: string | null) => Promise<void>>;
};

export const beginPreparation = (preparations: Preparations, key: string | null, presetText?: string): () => void => {
    const preparation = { presetText };
    preparations.set(key, preparation);
    return () => {
        if (preparations.get(key) === preparation) preparations.delete(key);
    };
};

export const queueWhileRecoveryHolds = async (sessionId: string, queue: () => void): Promise<boolean> => {
    if (!isClaudeRecoveryHeld(await readClaudeRecovery(sessionId))) return false;
    queue();
    return true;
};
