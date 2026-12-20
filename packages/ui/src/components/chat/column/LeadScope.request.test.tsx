import { expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import { I18nProvider } from '@/lib/i18n';
import { useUIStore } from '@/stores/useUIStore';
import { useLeadOverviewRequest } from './leadOverviewRequest';
import { LeadScope } from './LeadScope';
import type { OverviewState } from './useOverview';

test('a question request replaces Brief on repeated clicks and stays scoped to its lead', async () => {
  const win = new Window({ url: 'http://localhost/' });
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const globals = { window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement,
    Element: win.Element, ResizeObserver: win.ResizeObserver, IS_REACT_ACT_ENVIRONMENT: true };
  for (const [key, value] of Object.entries(globals)) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const originalUi = useUIStore.getState();
  const rect = win.HTMLElement.prototype.getBoundingClientRect;
  win.HTMLElement.prototype.getBoundingClientRect = function () {
    return Object.assign(rect.call(this), { width: 720 });
  };
  useUIStore.setState({ isMobile: false });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const overview: OverviewState = {
    data: undefined, busy: null, failed: false, settingsOpen: false,
    setSettingsOpen: () => undefined, reload: () => undefined, run: async () => undefined,
  };
  const render = async (sessionId: string) => act(async () => root.render(<I18nProvider>
    <LeadScope sessionId={sessionId} directory="/project" overview={overview} count={1} summaryTab={false}
      questions={<p>Question card</p>} send={null} news={[]}>Overview body</LeadScope>
  </I18nProvider>));
  try {
    await render('lead-a');
    const brief = host.querySelector<HTMLButtonElement>('[data-lead-brief]');
    if (!brief) throw new Error('Brief navigation missing');
    await act(async () => brief.click());
    expect(host.querySelector('[data-lead-scope]')?.getAttribute('data-lead-scope')).toBe('brief');
    await act(async () => useLeadOverviewRequest.getState().openQuestions('lead-a', '/project'));
    expect(host.querySelector('[data-lead-scope]')?.getAttribute('data-lead-scope')).toBe('questions');
    await act(async () => brief.click());
    await act(async () => useLeadOverviewRequest.getState().openQuestions('lead-a', '/project'));
    expect(host.querySelector('[data-lead-scope]')?.getAttribute('data-lead-scope')).toBe('questions');
    await render('lead-b');
    await act(async () => useLeadOverviewRequest.getState().openQuestions('lead-a', '/project'));
    expect(host.querySelector('[data-lead-scope]')?.getAttribute('data-lead-scope')).not.toBe('questions');
  } finally {
    await act(async () => root.unmount());
    useLeadOverviewRequest.getState().cancel();
    useUIStore.setState(originalUi, true);
    win.HTMLElement.prototype.getBoundingClientRect = rect;
    await win.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
