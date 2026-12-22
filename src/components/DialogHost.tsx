import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { closeDialog, useDialogStore, type DialogRequest } from '../stores/dialog';

export function DialogHost() {
  const current = useDialogStore((s) => s.current);
  if (!current) return null;
  return (
    <div className="modal-backdrop" onMouseDown={() => finish(current, null)}>
      <div
        // Four or more buttons need more room than the usual dialog width.
        className={`modal ${current.kind === 'choice' && current.choices.length > 3 ? 'modal--wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={current.title}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 className="modal__title">{current.title}</h2>
        {current.message ? <p className="modal__message">{current.message}</p> : null}
        {current.kind === 'choice' ? <ChoiceBody req={current} /> : <TextBody req={current} />}
      </div>
    </div>
  );
}

function finish(req: DialogRequest, value: string | null): void {
  closeDialog();
  req.resolve(value);
}

function ChoiceBody({ req }: { req: Extract<DialogRequest, { kind: 'choice' }> }) {
  const primary = useRef<HTMLButtonElement>(null);
  useEffect(() => primary.current?.focus(), []);
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') finish(req, null);
  };
  return (
    <div className="modal__actions" onKeyDown={onKey}>
      {req.choices.map((c) => (
        <button
          key={c.id}
          ref={c.primary ? primary : undefined}
          type="button"
          className={`btn ${c.primary ? 'btn--primary' : ''} ${c.danger ? 'btn--danger' : ''}`}
          onClick={() => finish(req, c.id)}
        >
          {c.label}
        </button>
      ))}
    </div>
  );
}

function TextBody({ req }: { req: Extract<DialogRequest, { kind: 'text' }> }) {
  const [value, setValue] = useState(req.initial);
  const input = useRef<HTMLInputElement>(null);
  const error = req.validate ? req.validate(value) : null;

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(0, req.selectLength ?? req.initial.length);
  }, [req]);

  const submit = (): void => {
    if (!error && value.trim()) finish(req, value.trim());
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <input
        ref={input}
        className="input"
        value={value}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && finish(req, null)}
        aria-invalid={error ? true : undefined}
      />
      <div className="modal__error">{error ?? ''}</div>
      <div className="modal__actions">
        <button type="button" className="btn" onClick={() => finish(req, null)}>
          Cancel
        </button>
        <button type="submit" className="btn btn--primary" disabled={Boolean(error) || !value.trim()}>
          OK
        </button>
      </div>
    </form>
  );
}
