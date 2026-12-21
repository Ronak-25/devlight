import { useEffect, useRef } from 'react';
import type { DbKind, DbTlsMode } from '../../types/ipc';
import { closeDraft, pickSqliteFile, saveDraft, testDraft, updateDraft } from './dbActions';
import { DEFAULT_PORT, KIND_LABEL, useDbStore } from './dbStore';

const KINDS: DbKind[] = ['postgres', 'mysql', 'sqlite', 'mongo'];

function tlsModes(kind: DbKind): DbTlsMode[] {
  return kind === 'postgres' ? ['disable', 'prefer', 'require'] : ['disable', 'require'];
}

/** New / edit connection dialog. Passwords go straight to the OS keychain on Save. */
export function ConnectionForm() {
  const d = useDbStore((s) => s.draft);
  const mongosh = useDbStore((s) => s.mongosh);
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => {
    first.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeDraft();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!d) return null;
  const c = d.config;
  const network = c.kind !== 'sqlite';
  const busy = d.busy !== null;

  return (
    <div className="modal-backdrop" onMouseDown={closeDraft}>
      <form
        className="modal db-form"
        role="dialog"
        aria-modal="true"
        aria-label={d.id === null ? 'New database connection' : 'Edit database connection'}
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          void saveDraft();
        }}
      >
        <h2 className="modal__title">{d.id === null ? 'New connection' : `Edit “${c.name}”`}</h2>
        <div className="db-form__grid">
          <label htmlFor="db-kind">Type</label>
          <select id="db-kind" value={c.kind} onChange={(e) => updateDraft({ kind: e.target.value as DbKind })}>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>

          <label htmlFor="db-name">Name</label>
          <input id="db-name" ref={first} value={c.name} maxLength={100} onChange={(e) => updateDraft({ name: e.target.value })} required />

          {network ? (
            <>
              <label htmlFor="db-host">Host</label>
              <div className="db-form__row">
                <input id="db-host" value={c.host} onChange={(e) => updateDraft({ host: e.target.value.trim() })} spellCheck={false} required />
                <input
                  aria-label="Port"
                  className="db-form__port"
                  inputMode="numeric"
                  placeholder={String(DEFAULT_PORT[c.kind])}
                  value={c.port ?? ''}
                  onChange={(e) => {
                    const v = e.target.value.replace(/\D/g, '');
                    updateDraft({ port: v === '' ? null : Math.min(Number(v), 65535) });
                  }}
                />
              </div>

              <label htmlFor="db-user">User</label>
              <input id="db-user" value={c.user} autoComplete="off" spellCheck={false} onChange={(e) => updateDraft({ user: e.target.value })} />

              <label htmlFor="db-password">Password</label>
              <div>
                <input
                  id="db-password"
                  type="password"
                  autoComplete="new-password"
                  value={d.password}
                  disabled={d.clearPassword}
                  placeholder={c.hasPassword ? 'Saved in the keychain (unchanged)' : 'None'}
                  onChange={(e) => updateDraft({}, { password: e.target.value })}
                />
                {c.hasPassword ? (
                  <label className="db-form__check">
                    <input type="checkbox" checked={d.clearPassword} onChange={(e) => updateDraft({}, { clearPassword: e.target.checked, password: '' })} />
                    Remove the saved password
                  </label>
                ) : null}
              </div>

              <label htmlFor="db-database">Database</label>
              <input
                id="db-database"
                value={c.database}
                spellCheck={false}
                placeholder={c.kind === 'postgres' ? 'Default: same as the user' : c.kind === 'mongo' ? 'e.g. test' : 'Optional'}
                onChange={(e) => updateDraft({ database: e.target.value })}
              />

              <label htmlFor="db-tls">TLS</label>
              <select id="db-tls" value={c.tls} onChange={(e) => updateDraft({ tls: e.target.value as DbTlsMode })}>
                {tlsModes(c.kind).map((m) => (
                  <option key={m} value={m}>
                    {m === 'disable' ? 'Off' : m === 'prefer' ? 'If available' : 'Required (verify certificate)'}
                  </option>
                ))}
              </select>

              {c.kind === 'mongo' ? (
                <>
                  <label htmlFor="db-options">Options</label>
                  <input
                    id="db-options"
                    value={c.options}
                    spellCheck={false}
                    placeholder="e.g. authSource=admin&replicaSet=rs0"
                    onChange={(e) => updateDraft({ options: e.target.value.trim() })}
                  />
                </>
              ) : null}
            </>
          ) : (
            <>
              <label htmlFor="db-path">File</label>
              <div className="db-form__row">
                <input id="db-path" value={c.path} readOnly placeholder="Choose a database file" title={c.path} />
                <button type="button" className="btn btn--small" onClick={() => void pickSqliteFile()}>
                  Choose…
                </button>
              </div>
            </>
          )}

          {c.kind !== 'mongo' ? (
            <>
              <span />
              <label className="db-form__check">
                <input type="checkbox" checked={c.readOnly} onChange={(e) => updateDraft({ readOnly: e.target.checked })} />
                Read-only (the server refuses writes)
              </label>
            </>
          ) : null}
        </div>

        {c.kind === 'mongo' && mongosh === null ? (
          <p className="db-form__note error-text">mongosh was not found on your PATH. Install the MongoDB Shell to use MongoDB connections.</p>
        ) : null}
        {c.kind === 'mongo' ? (
          <p className="db-form__note muted">MongoDB scripts run through your mongosh. The connection string is passed in its environment, not on the command line.</p>
        ) : null}
        {d.result ? <p className={`db-form__result ${d.result.ok ? 'is-ok' : 'error-text'}`}>{d.result.text}</p> : null}

        <div className="modal__actions">
          <button type="button" className="btn" disabled={busy} onClick={() => void testDraft()}>
            {d.busy === 'test' ? 'Testing…' : 'Test'}
          </button>
          <span className="scm__spacer" />
          <button type="button" className="btn" onClick={closeDraft}>
            Cancel
          </button>
          <button type="submit" className="btn btn--primary" disabled={busy}>
            {d.busy === 'save' ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}
