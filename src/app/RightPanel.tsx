import { lazy, Suspense } from 'react';
import { useLayoutStore, type RightView } from '../stores/layout';

// Separate chunks (with their CSS): each loads the first time its view opens.
const MarkdownPreview = lazy(() => import('../modules/markdown/MarkdownPreview'));
const ClaudePanel = lazy(() => import('../modules/ai/ClaudePanel'));

const ClaudeCode = lazy(() => import('../modules/claudeCode/ClaudeCode'));

const VIEWS: ReadonlyArray<readonly [RightView, string]> = [
  ['preview', 'Preview'],
  ['claude', 'Claude'],
  ['code', 'Claude Code'],
];

/** The right-hand panel: the Markdown preview, the Claude chat or Claude Code, as tabs. */
export function RightPanel() {
  const view = useLayoutStore((s) => s.rightView);
  const show = useLayoutStore((s) => s.showRight);
  const title = VIEWS.find(([id]) => id === view)?.[1] ?? 'Preview';
  return (
    <section className="panel shell__right" aria-label={title}>
      <header className="panel__header right-tabs">
        <div className="right-tabs__list" role="tablist" aria-label="Side Panel">
          {VIEWS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`right-tab-${id}`}
              aria-selected={view === id}
              aria-controls="right-panel-body"
              className={`right-tabs__tab right-tabs__tab--${id} ${view === id ? 'is-active' : ''}`}
              onClick={() => show(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </header>
      <div className="panel__body" id="right-panel-body" role="tabpanel" aria-labelledby={`right-tab-${view}`}>
        <Suspense fallback={null}>{view === 'code' ? <ClaudeCode /> : view === 'claude' ? <ClaudePanel /> : <MarkdownPreview />}</Suspense>
      </div>
    </section>
  );
}
