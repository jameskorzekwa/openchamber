import { expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Window } from 'happy-dom';
import type { Session } from '@/lib/opencode/model';
import { I18nProvider } from '@/lib/i18n';
import { SessionDeleteSummary } from './SessionDeleteSummary';

const session = (id: string): Session => ({
    id,
    title: `Conversation ${id}`,
    projectID: 'project',
    directory: '/home/james/project',
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 1 },
});

test('deletion preview lists five sessions and reports the remaining count', () => {
    const browser = new Window();
    browser.document.body.innerHTML = renderToStaticMarkup(
        <I18nProvider>
            <SessionDeleteSummary
                sessions={Array.from({ length: 7 }, (_, index) => session(String(index)))}
                isWorktreeDelete={false}
                targetWorktree={null}
                homeDirectory="/home/james"
                uncommittedCheck="clean"
                unpushedSubmodules={[]}
            />
        </I18nProvider>,
    );
    const items = Array.from(browser.document.querySelectorAll('li'));
    expect(items).toHaveLength(6);
    expect(items.slice(0, 5).map((item) => item.querySelector('[dir="auto"]')?.textContent)).toEqual([
        'Conversation 0', 'Conversation 1', 'Conversation 2', 'Conversation 3', 'Conversation 4',
    ]);
    expect(items[5].textContent).toContain('2');
    expect(browser.document.body.textContent).not.toContain('Conversation 5');
    browser.happyDOM.abort();
});

test('worktree preview names its target and warns about dirty worktrees and failed checks only', () => {
    const browser = new Window();
    const render = (uncommittedCheck: 'dirty' | 'failed' | 'clean' | 'checking') => renderToStaticMarkup(
        <I18nProvider>
            <SessionDeleteSummary
                sessions={[]}
                isWorktreeDelete
                targetWorktree={{
                    path: '/home/james/project/worktree',
                    projectDirectory: '/home/james/project',
                    branch: 'feature',
                    label: 'Feature checkout',
                }}
                homeDirectory="/home/james"
                uncommittedCheck={uncommittedCheck}
                unpushedSubmodules={[]}
            />
        </I18nProvider>,
    );
    browser.document.body.innerHTML = render('dirty');
    expect(browser.document.body.textContent).toContain('Feature checkout');
    expect(browser.document.body.textContent).toContain('~/project/worktree');
    expect(browser.document.querySelector('[class*="status-warning-text"]')?.textContent).toBeTruthy();
    expect(browser.document.querySelector('ul')).toBeNull();
    browser.document.body.innerHTML = render('failed');
    expect(browser.document.querySelector('[class*="status-warning-text"]')?.textContent).toBeTruthy();
    for (const settled of ['clean', 'checking'] as const) {
        browser.document.body.innerHTML = render(settled);
        expect(browser.document.querySelector('[class*="status-warning-text"]')).toBeNull();
    }
    browser.happyDOM.abort();
});
