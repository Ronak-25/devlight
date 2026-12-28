import appIcon from '../../assets/app-icon.svg';
import type { UpdateInfo } from '../types/ipc';
import { closeUpdateCard, getUpdate, showReleaseNotes, useUpdateStore } from '../stores/update';

/** A new version of DevLite, in the corner above the pop-ups. It stays until it is answered. */
export function UpdateCard() {
  const found = useUpdateStore((s) => s.available);
  const card = useUpdateStore((s) => s.card);
  if (!found || card === 'closed') return null;
  return (
    <section className="update-card" role="status" aria-label="DevLite update">
      <button type="button" className="popup__close" aria-label="Close update" title="Close" onClick={closeUpdateCard} />
      {card === 'install' ? <Install found={found} /> : <NewVersion found={found} />}
    </section>
  );
}

function NewVersion({ found }: { found: UpdateInfo }) {
  return (
    <>
      <div className="update-card__head">
        <img src={appIcon} alt="" width={44} height={44} />
        <div>
          <h2>A new DevLite is ready</h2>
          <p className="update-card__versions">
            <span>{found.current}</span>
            <span aria-label="to">→</span>
            <strong>{found.latest}</strong>
          </p>
        </div>
      </div>
      <div className="update-card__actions">
        <button type="button" className="btn btn--primary" onClick={() => void getUpdate(found)}>
          {found.download ? 'Download' : 'Open Release Page'}
        </button>
        {found.download ? (
          <button type="button" className="btn" onClick={() => void showReleaseNotes(found)}>
            What’s New
          </button>
        ) : null}
        <button type="button" className="update-card__later" onClick={closeUpdateCard}>
          Later
        </button>
      </div>
    </>
  );
}

function Install({ found }: { found: UpdateInfo }) {
  return (
    <>
      <div className="update-card__head">
        <img src={appIcon} alt="" width={44} height={44} />
        <div>
          <h2>Downloading in your browser</h2>
          <p>When DevLite {found.latest} is there:</p>
        </div>
      </div>
      <ol className="update-card__steps">
        <li>Quit DevLite (⌘Q)</li>
        <li>Open the downloaded file</li>
        <li>Drag DevLite to Applications and choose Replace</li>
      </ol>
      <div className="update-card__actions">
        <button type="button" className="btn" onClick={closeUpdateCard}>
          Got It
        </button>
        <button type="button" className="update-card__later" onClick={() => void getUpdate(found)}>
          Download again
        </button>
      </div>
    </>
  );
}
