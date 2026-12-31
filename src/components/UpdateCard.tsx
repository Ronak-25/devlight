import appIcon from '../../assets/app-icon.svg';
import type { UpdateInfo } from '../types/ipc';
import { closeUpdateCard, getUpdate, installUpdate, moveToApplications, restartToUpdate, showReleaseNotes, useUpdateStore } from '../stores/update';

/** A new version of DevLite, in the corner above the pop-ups. It stays until it is answered. */
export function UpdateCard() {
  const found = useUpdateStore((s) => s.available);
  const card = useUpdateStore((s) => s.card);
  if (card === 'move') {
    return (
      <section className="update-card" role="status" aria-label="Install DevLite">
        <button type="button" className="popup__close" aria-label="Close" title="Close" onClick={closeUpdateCard} />
        <Move />
      </section>
    );
  }
  if (!found || card === 'closed') return null;
  return (
    <section className="update-card" role="status" aria-label="DevLite update">
      <button type="button" className="popup__close" aria-label="Close update" title="Close" onClick={closeUpdateCard} />
      {card === 'install' ? <Install found={found} /> : <NewVersion found={found} />}
    </section>
  );
}

function NewVersion({ found }: { found: UpdateInfo }) {
  const own = useUpdateStore((s) => s.own);
  if (own !== 'none') return <Own found={found} own={own} />;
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
        <button type="button" className="btn btn--primary" onClick={() => void (found.installs ? installUpdate(found) : getUpdate(found))}>
          {found.installs ? 'Update Now' : found.download ? 'Download' : 'Open Release Page'}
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

/** It runs from the disk image: one click instead of dragging. */
function Move() {
  return (
    <>
      <div className="update-card__head">
        <img src={appIcon} alt="" width={44} height={44} />
        <div>
          <h2>Install DevLite on this Mac</h2>
          <p>It moves to Applications and opens there. Updates then install by themselves.</p>
        </div>
      </div>
      <div className="update-card__actions">
        <button type="button" className="btn btn--primary" onClick={() => void moveToApplications()}>
          Move to Applications
        </button>
        <button type="button" className="update-card__later" onClick={closeUpdateCard}>
          Not Now
        </button>
      </div>
    </>
  );
}

/** DevLite installs it by itself. */
function Own({ found, own }: { found: UpdateInfo; own: number | 'ready' }) {
  return (
    <>
      <div className="update-card__head">
        <img src={appIcon} alt="" width={44} height={44} />
        <div>
          <h2>{own === 'ready' ? `DevLite ${found.latest} is ready` : `Getting DevLite ${found.latest}`}</h2>
          <p>{own === 'ready' ? 'It opens with your projects as they are now.' : own < 100 ? 'You can go on working.' : 'Checking it…'}</p>
        </div>
      </div>
      {own === 'ready' ? (
        <div className="update-card__actions">
          <button type="button" className="btn btn--primary" onClick={() => void restartToUpdate()}>
            Restart to Update
          </button>
          <button type="button" className="update-card__later" onClick={closeUpdateCard}>
            Later
          </button>
        </div>
      ) : (
        <progress className="update-card__progress" aria-label="Download" max={100} value={own} />
      )}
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
