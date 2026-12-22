import { useRef } from 'react';
import { kv, uid, type FormField, type KV } from './apiCore';

interface Props<T extends KV> {
  rows: readonly T[];
  onChange: (rows: T[]) => void;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  /** Keys are fixed (path variables): no adding, removing or renaming rows. */
  fixedKeys?: boolean;
  /** form-data: each row can be text or a file. */
  files?: { onPick: () => Promise<string | null> };
  label: string;
  /** Hide values (secrets). */
  compact?: boolean;
}

/** Postman-style key/value rows with an always-empty last row for adding. */
export function KeyValueTable<T extends KV>({
  rows,
  onChange,
  keyPlaceholder = 'Key',
  valuePlaceholder = 'Value',
  fixedKeys = false,
  files,
  label,
  compact = false,
}: Props<T>) {
  const update = (i: number, patch: Partial<FormField>): void => {
    const next = rows.slice() as T[];
    const row = next[i];
    if (row) next[i] = { ...row, ...patch };
    onChange(next);
  };
  // The empty last row's id becomes the new row's id, so the input keeps focus while typing.
  const ghostId = useRef(uid());
  const add = (patch: Partial<FormField>): void => {
    const row = { ...kv(), id: ghostId.current, ...(files ? { type: 'text' } : {}), ...patch } as unknown as T;
    ghostId.current = uid();
    onChange([...rows, row]);
  };
  const remove = (i: number): void => onChange(rows.filter((_, j) => j !== i) as T[]);

  const shown: (T | null)[] = fixedKeys ? [...rows] : [...rows, null];
  return (
    <div className={`api-kv ${compact ? 'api-kv--compact' : ''} ${files ? 'api-kv--files' : ''}`} role="table" aria-label={label}>
      {shown.map((row, i) => {
        const ghost = row === null;
        const field = row as FormField | null;
        const isFile = Boolean(files && field?.type === 'file');
        return (
          <div className={`api-kv__row ${ghost ? 'is-ghost' : ''} ${row && !row.enabled ? 'is-off' : ''}`} role="row" key={row?.id ?? ghostId.current}>
            <input
              type="checkbox"
              className="api-kv__check"
              aria-label="Enabled"
              checked={row ? row.enabled : false}
              disabled={ghost}
              onChange={(e) => update(i, { enabled: e.target.checked })}
            />
            <input
              className="api-kv__key"
              placeholder={keyPlaceholder}
              aria-label={keyPlaceholder}
              value={row?.key ?? ''}
              readOnly={fixedKeys}
              spellCheck={false}
              onChange={(e) => (ghost ? add({ key: e.target.value }) : update(i, { key: e.target.value }))}
            />
            {files ? (
              <select
                className="api-kv__type"
                aria-label="Type"
                value={field?.type ?? 'text'}
                disabled={ghost}
                onChange={(e) => update(i, { type: e.target.value as FormField['type'], value: '' })}
              >
                <option value="text">Text</option>
                <option value="file">File</option>
              </select>
            ) : null}
            {isFile && files ? (
              <button
                type="button"
                className="api-kv__file"
                title={field?.value || 'Choose a file'}
                onClick={() => void files.onPick().then((path) => path && update(i, { value: path }))}
              >
                {field?.value ? field.value.split(/[\\/]/).pop() : 'Choose file…'}
              </button>
            ) : (
              <input
                className="api-kv__value"
                placeholder={valuePlaceholder}
                aria-label={valuePlaceholder}
                value={row?.value ?? ''}
                spellCheck={false}
                onChange={(e) => (ghost ? add({ value: e.target.value }) : update(i, { value: e.target.value }))}
              />
            )}
            {!fixedKeys && !ghost ? (
              <button type="button" className="icon-btn api-kv__del" title="Remove" aria-label="Remove row" onClick={() => remove(i)}>
                ✕
              </button>
            ) : (
              <span className="api-kv__del" />
            )}
          </div>
        );
      })}
    </div>
  );
}
