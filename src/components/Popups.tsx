import { dismissNotice, holdNotice, useNotifyStore } from '../stores/notify';

/** Messages in the bottom right corner: errors, and those with something to do about them. */
export function Popups() {
  const list = useNotifyStore((s) => s.popups);
  if (list.length === 0) return null;
  return (
    <div className="popups">
      {list.map((n) => (
        <div
          key={n.id}
          className={`popup is-${n.level}`}
          role={n.level === 'error' ? 'alert' : 'status'}
          onMouseEnter={() => holdNotice(n, true)}
          onMouseLeave={() => holdNotice(n, false)}
        >
          <span className="popup__icon" aria-hidden="true" />
          <div className="popup__body">
            <p className="popup__text">{n.text}</p>
            {n.actions.length > 0 ? (
              <div className="popup__actions">
                {n.actions.map((a) => (
                  <button
                    key={a.label}
                    type="button"
                    className="btn btn--small"
                    onClick={() => {
                      dismissNotice(n.id);
                      a.run();
                    }}
                  >
                    {a.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <button type="button" className="popup__close" aria-label="Close message" title="Close" onClick={() => dismissNotice(n.id)} />
        </div>
      ))}
    </div>
  );
}
