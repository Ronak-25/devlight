import { useState, type FormEvent } from 'react';
import { aiService } from '../../services/ai';
import { toIpcError } from '../../services/ipc';
import { markdownService } from '../../services/markdown';
import { notify } from '../../stores/notify';
import type { AiCredential, AiModel } from '../../types/ipc';
import { MODELS, refreshStatus, setAiView, updateAiSettings, useAiStore } from './aiStore';

const SOURCE: Record<AiCredential, string> = {
  key: 'Your API key, saved in the system keychain',
  environment: 'The ANTHROPIC_API_KEY environment variable',
  signIn: 'Your Claude Console sign-in (ant auth login)',
  none: 'Not set up yet',
};

/** Connecting DevLite to Claude, and Claude's options. */
export function AiSettingsView() {
  const status = useAiStore((s) => s.status);
  const statusError = useAiStore((s) => s.statusError);
  const settings = useAiStore((s) => s.settings);
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const connected = status !== null && status.credential !== 'none';

  const save = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      useAiStore.setState({ status: await aiService.setKey(key) });
      setKey('');
      notify('Claude is connected.');
    } catch (err) {
      setError(toIpcError(err).message);
    } finally {
      setSaving(false);
    }
  };
  const remove = async (): Promise<void> => {
    try {
      useAiStore.setState({ status: await aiService.clearKey() });
    } catch (err) {
      setError(toIpcError(err).message);
    }
  };
  const open = (url: string): void => {
    markdownService.openExternal(url).catch(() => undefined);
  };
  const modelSelect = (value: AiModel, onChange: (m: AiModel) => void, label: string) => (
    <select className="ai-model" aria-label={label} value={value} onChange={(e) => onChange(e.target.value as AiModel)}>
      {MODELS.map((m) => (
        <option key={m.id} value={m.id}>
          {m.name} · {m.hint}
        </option>
      ))}
    </select>
  );

  return (
    <div className="ai-settings">
      <div className="ai-settings__head">
        <span className="ai-settings__title">Claude</span>
        {connected ? (
          <button type="button" className="btn btn--small" onClick={() => setAiView('chat')}>
            Back to Chat
          </button>
        ) : null}
      </div>

      <section className="ai-settings__section" aria-label="Connection">
        <h3>Connection</h3>
        <p className="ai-settings__status">
          <span className={`ai-dot ${connected ? 'is-on' : ''}`} aria-hidden="true" />
          {status ? SOURCE[status.credential] : statusError ?? 'Checking…'}
        </p>
        {!connected ? (
          <>
            <p>DevLite talks to Claude directly with your own Claude Console account. Connect it one of two ways:</p>
            <ol className="ai-settings__steps">
              <li>
                <strong>Sign in</strong> (recommended): in a terminal, run <code>ant auth login</code> and sign in with your
                Claude Console account in the browser. Then{' '}
                <button type="button" className="ai-link" onClick={() => void refreshStatus()}>
                  check again
                </button>
                .
              </li>
              <li>
                <strong>Or use an API key</strong> from{' '}
                <button type="button" className="ai-link" onClick={() => open('https://platform.claude.com/settings/keys')}>
                  platform.claude.com
                </button>
                , pasted below.
              </li>
            </ol>
          </>
        ) : null}
        <form className="ai-settings__key" onSubmit={(e) => void save(e)}>
          <input
            type="password"
            className="ai-settings__input"
            autoComplete="off"
            spellCheck={false}
            placeholder={status?.credential === 'key' ? 'Replace the saved API key' : 'sk-ant-…'}
            aria-label="Claude API key"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <button type="submit" className="btn btn--primary btn--small" disabled={!key.trim() || saving}>
            {saving ? 'Saving…' : 'Save Key'}
          </button>
          {status?.credential === 'key' ? (
            <button type="button" className="btn btn--small" onClick={() => void remove()}>
              Remove Key
            </button>
          ) : null}
        </form>
        {error ? (
          <p className="ai-settings__error" role="alert">
            {error}
          </p>
        ) : null}
        <p className="ai-settings__note">
          The key stays in the system keychain and is only sent to Anthropic. Requests are billed to your Claude Console
          account.
        </p>
      </section>

      <section className="ai-settings__section" aria-label="Models">
        <h3>Chat and Inline Edit</h3>
        <label className="ai-settings__row">
          <span>Model</span>
          {modelSelect(settings.model, (model) => updateAiSettings({ model }), 'Chat model')}
        </label>
      </section>

      <section className="ai-settings__section" aria-label="Autocomplete">
        <h3>Autocomplete</h3>
        <label className="ai-settings__row">
          <span>Suggest code while typing</span>
          <input
            type="checkbox"
            className="ai-settings__check"
            checked={settings.autocomplete}
            onChange={(e) => updateAiSettings({ autocomplete: e.target.checked })}
          />
        </label>
        <label className="ai-settings__row">
          <span>Model</span>
          {modelSelect(settings.completionModel, (completionModel) => updateAiSettings({ completionModel }), 'Autocomplete model')}
        </label>
        <p className="ai-settings__note">
          A suggestion appears after you pause typing; Tab accepts it, Esc dismisses it. Each suggestion is a request to Claude,
          so Haiku 5.5 is the fastest and cheapest choice here.
        </p>
      </section>
    </div>
  );
}
