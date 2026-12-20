import React from 'react';
import { cancelWhenLayoutSettled, onLayoutAnimationStart, onWidthDragStart, runWhenLayoutSettled } from '@/lib/layoutAnimation';
import type { TimelineScrollMode } from '@/components/chat/lib/scroll/timelineScrollAnchoring';

const ANIMATION_END_CORRECTION_MAX_PX = 64;

export const useTimelineLayout = (
    scrollNode: HTMLDivElement | null,
    state: {
        pinnedThroughAnimationRef: React.RefObject<boolean>;
        userGenerationRef: React.RefObject<number>;
        userOwnsScrollRef: React.RefObject<boolean>;
        isAtEndRef: React.RefObject<boolean>;
        modeRef: React.RefObject<TimelineScrollMode>;
        animationEndCorrectionRef: React.RefObject<number>;
    },
) => {
    const { pinnedThroughAnimationRef, userGenerationRef, userOwnsScrollRef, isAtEndRef, modeRef, animationEndCorrectionRef } = state;
    React.useEffect(() => {
        if (!scrollNode) return;
        let startGeneration = 0;
        const settle = () => {
            if (!pinnedThroughAnimationRef.current) return;
            pinnedThroughAnimationRef.current = false;
            if (userGenerationRef.current !== startGeneration || userOwnsScrollRef.current) return;
            isAtEndRef.current = true;
            modeRef.current = 'following-end';
            const end = scrollNode.scrollHeight - scrollNode.clientHeight + animationEndCorrectionRef.current;
            if (Math.abs(end - scrollNode.scrollTop) > 1) scrollNode.scrollTop = end;
        };
        const release = onLayoutAnimationStart(() => {
            if (userOwnsScrollRef.current || !isAtEndRef.current || modeRef.current !== 'following-end') return;
            const correction = scrollNode.scrollTop - (scrollNode.scrollHeight - scrollNode.clientHeight);
            animationEndCorrectionRef.current = Math.abs(correction) <= ANIMATION_END_CORRECTION_MAX_PX ? correction : 0;
            pinnedThroughAnimationRef.current = true;
            startGeneration = userGenerationRef.current;
            runWhenLayoutSettled(settle);
        });
        return () => {
            release();
            cancelWhenLayoutSettled(settle);
            pinnedThroughAnimationRef.current = false;
        };
    }, [scrollNode, pinnedThroughAnimationRef, userGenerationRef, userOwnsScrollRef, isAtEndRef, modeRef, animationEndCorrectionRef]);

    React.useEffect(() => {
        if (!scrollNode) return;
        const settle = () => scrollNode.removeAttribute('data-columns-moving');
        const release = onWidthDragStart(() => {
            scrollNode.setAttribute('data-columns-moving', '');
            runWhenLayoutSettled(settle);
        });
        return () => {
            release();
            cancelWhenLayoutSettled(settle);
            settle();
        };
    }, [scrollNode]);
};
