import { useEffect, useMemo, useRef } from 'react';
import { VirtualList } from '../../components/VirtualList';
import { useUiStore } from '../../stores/ui';
import { openFile } from '../editor/editorApi';
import {
  clearSearch,
  replaceAllMatches,
  runSearch,
  setReplaceText,
  toggleReplace,
  scheduleSearch,
  setSearchOptions,
  toggleCollapsed,
  useSearchStore,
  type FileResult,
} from './searchStore';
import type { SearchMatch } from '../../types/ipc';
import { baseName, parentPath } from '../../utils/path';
import { fileIconKey } from '../explorer/fileIcon';

type Row = { kind: 'file'; file: FileResult; collapsed: boolean } | { kind: 'match'; match: SearchMatch };

const ROW_HEIGHT = 22;

export function SearchView() {
  const options = useSearchStore((s) => s.options);
  const files = useSearchStore((s) => s.files);
  const collapsed = useSearchStore((s) => s.collapsed);
  const running = useSearchStore((s) => s.running);
  const total = useSearchStore((s) => s.total);
  const truncated = useSearchStore((s) => s.truncated);
  const error = useSearchStore((s) => s.error);
  const searched = useSearchStore((s) => s.searched);
  const replaceOpen = useSearchStore((s) => s.replaceOpen);
  const replace = useSearchStore((s) => s.replace);
  const replacing = useSearchStore((s) => s.replacing);
  const focusToken = useUiStore((s) => s.searchFocusToken);
  const canReplace = !running && !replacing && total > 0 && searched === options.query;
  // Matches show the replacement next to the struck-out text while the Replace field is open.
  const preview = replaceOpen ? replace : null;
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusToken]);

  const rows = useMemo(() => {
    const out: Row[] = [];
    for (const file of files) {
      const c = collapsed[file.path] === true;
      out.push({ kind: 'file', file, collapsed: c });
      if (!c) for (const match of file.matches) out.push({ kind: 'match', match });
    }
    return out;
  }, [files, collapsed]);

  const toggle = (key: 'caseSensitive' | 'wholeWord' | 'regex'): void => {
    setSearchOptions({ [key]: !options[key] });
    void runSearch();
  };

  return (
    <div className="search-view">
      <form
        className={`search-view__form ${replaceOpen ? 'has-replace' : ''}`}
        onSubmit={(e) => {
          e.preventDefault();
          void runSearch();
        }}
      >
        <button
          type="button"
          className="search-view__expand"
          data-open={String(replaceOpen)}
          title="Toggle Replace"
          aria-label="Toggle Replace"
          aria-expanded={replaceOpen}
          onClick={toggleReplace}
        />
        <div className="search-view__fields">
        <div className="search-view__input">
          <input
            ref={input}
            className="input"
            placeholder="Search"
            value={options.query}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(e) => {
              setSearchOptions({ query: e.target.value });
              scheduleSearch();
            }}
            onKeyDown={(e) => e.key === 'Escape' && clearSearch()}
            aria-label="Search text"
          />
          <button type="button" className={`toggle ${options.caseSensitive ? 'is-on' : ''}`} title="Match Case" onClick={() => toggle('caseSensitive')}>
            Aa
          </button>
          <button type="button" className={`toggle ${options.wholeWord ? 'is-on' : ''}`} title="Match Whole Word" onClick={() => toggle('wholeWord')}>
            ab
          </button>
          <button type="button" className={`toggle ${options.regex ? 'is-on' : ''}`} title="Use Regular Expression" onClick={() => toggle('regex')}>
            .*
          </button>
        </div>
        {replaceOpen ? (
          <div className="search-view__input search-view__input--replace">
            <input
              className="input"
              placeholder="Replace"
              value={replace}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(e) => setReplaceText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void replaceAllMatches();
                }
              }}
              aria-label="Replace text"
            />
            <button
              type="button"
              className="toggle search-view__replace-all"
              title="Replace All (⌘↵)"
              aria-label="Replace All"
              disabled={!canReplace}
              onClick={() => void replaceAllMatches()}
            />
          </div>
        ) : null}
        </div>
      </form>
      <div className="search-view__summary muted">
        {error ? (
          <span className="text-danger">{error}</span>
        ) : replacing ? (
          'Replacing…'
        ) : running ? (
          `Searching… ${total} ${total === 1 ? 'result' : 'results'}`
        ) : !options.query ? null : searched !== options.query ? (
          'Searching…'
        ) : total > 0 ? (
          `${total} ${total === 1 ? 'result' : 'results'} in ${files.length} ${files.length === 1 ? 'file' : 'files'}${
            truncated ? ' (limit reached; refine the search)' : ''
          }`
        ) : (
          'No results'
        )}
      </div>
      <VirtualList
        items={rows}
        rowHeight={ROW_HEIGHT}
        ariaLabel="Search results"
        className="search-view__results"
        getKey={(r) => (r.kind === 'file' ? `f:${r.file.path}` : `m:${r.match.path}:${r.match.line}:${r.match.column}`)}
        renderRow={(r) =>
          r.kind === 'file' ? (
            <div className="search-row search-row--file" title={r.file.path} onClick={() => toggleCollapsed(r.file.path)}>
              <span className="tree-row__chevron" data-open={String(!r.collapsed)} aria-hidden="true" />
              <span className="tree-row__icon" data-icon={fileIconKey(baseName(r.file.relPath), 'file', false)} aria-hidden="true" />
              <span className="search-row__name">
                {baseName(r.file.relPath)}
                {/[\\/]/.test(r.file.relPath) ? <span className="search-row__dir">{parentPath(r.file.relPath)}</span> : null}
              </span>
              <span className="count">{r.file.matches.length}</span>
            </div>
          ) : (
            <div
              className="search-row search-row--match"
              onClick={() =>
                void openFile(r.match.path, { line: r.match.line, column: r.match.column, length: r.match.length })
              }
              title={`Line ${r.match.line}`}
            >
              <Preview match={r.match} replace={preview} />
            </div>
          )
        }
      />
    </div>
  );
}

function Preview({ match, replace }: { match: SearchMatch; replace: string | null }) {
  const { preview, previewOffset, length } = match;
  const found = preview.slice(previewOffset, previewOffset + length);
  return (
    <span className="search-row__preview">
      {preview.slice(0, previewOffset)}
      {replace === null ? (
        <mark>{found}</mark>
      ) : (
        <>
          <del className="search-row__old">{found}</del>
          {replace ? <ins className="search-row__new">{replace}</ins> : null}
        </>
      )}
      {preview.slice(previewOffset + length)}
    </span>
  );
}
