/** Claude writes the commit message from the changes; the user edits it before committing. */
import { create } from 'zustand';
import { aiService, newRequestId } from '../../services/ai';
import { toIpcError } from '../../services/ipc';
import { notify, notifyError } from '../../stores/notify';
import { loadAiSettings, useAiStore } from '../ai/aiStore';
import { useGitStore } from './gitStore';

/** The request that is running, if any. */
export const useWriting = create<{ id: string | null }>()(() => ({ id: null }));

/** Starts it, or stops the one that is running. */
export async function writeMessage(): Promise<void> {
  const running = useWriting.getState().id;
  if (running) {
    useWriting.setState({ id: null });
    await aiService.cancel(running).catch(() => undefined);
    return;
  }
  const id = newRequestId('commit');
  useWriting.setState({ id });
  const { repo, message: before } = useGitStore.getState();
  try {
    await loadAiSettings();
    const text = await aiService.commitMessage(id, useAiStore.getState().settings.completionModel, repo);
    const now = useGitStore.getState();
    // Stopped, another repository is shown, or the user has typed one meanwhile.
    if (useWriting.getState().id !== id || !text || now.repo !== repo || now.message !== before) return;
    useGitStore.setState({ message: text });
    if (before.trim()) {
      notify('Claude wrote a new commit message.', 'info', [
        { label: 'Undo', run: () => useGitStore.getState().message === text && useGitStore.setState({ message: before }) },
      ]);
    }
  } catch (e) {
    if (useWriting.getState().id === id) notifyError('Could not write a commit message', toIpcError(e));
  } finally {
    if (useWriting.getState().id === id) useWriting.setState({ id: null });
  }
}
