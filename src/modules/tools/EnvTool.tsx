import { useCallback, useEffect, useMemo, useState } from 'react';
import { fsService } from '../../services/fs';
import { notifyError } from '../../stores/notify';
import { useWorkspaceStore } from '../../stores/workspace';
import { relativeTo } from '../../utils/path';
import { docText, openFile, replaceDocText } from '../editor/editorApi';
import { onDocEvent } from '../editor/registry';
import { compareEnv, findEnvFolders, readEnv, withNames, type EnvFile, type EnvState } from './envFiles';

const SAY: Record<EnvState, string> = { set: 'Set', empty: 'Empty', missing: 'Missing' };

/** The `.env` files of a folder beside each other. Shows names only, never a value. */
export function EnvTool() {
  const root = useWorkspaceStore((s) => s.current?.root ?? null);
  const [folders, setFolders] = useState<{ path: string; files: string[] }[] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [files, setFiles] = useState<EnvFile[]>([]);

  const load = useCallback(async () => {
    if (root) setFolders(await findEnvFolders(root));
  }, [root]);
  useEffect(() => void load(), [load]);
  const folder = folders?.find((f) => f.path === picked) ?? folders?.[0];

  useEffect(() => {
    let current = true;
    const read = (): void => void readEnv(folder?.files ?? []).then((f) => current && setFiles(f));
    read();
    const stop = onDocEvent((e) => {
      if (e.type === 'saved') read();
    });
    return () => {
      current = false;
      stop();
    };
  }, [folder]);

  const rows = useMemo(() => compareEnv(files), [files]);
  const missing = (i: number): string[] => rows.filter((r) => r.states[i] === 'missing').map((r) => r.name);

  const add = async (file: EnvFile, names: string[]): Promise<void> => {
    try {
      const text = docText(file.path) ?? (await fsService.read(file.path)).content;
      if (await replaceDocText(file.path, withNames(text, names))) setFiles(await readEnv(folder?.files ?? []));
    } catch (e) {
      notifyError(`Could not change ${file.name}`, e);
    }
  };

  if (!root) return <p className="muted tools__pad">Open a folder to compare its .env files.</p>;
  if (!folders) return <p className="muted tools__pad">Looking…</p>;
  if (!folder) return <p className="muted tools__pad">This project has no .env files.</p>;
  return (
    <div className="tools__pad">
      <div className="tools__bar">
        {folders.length > 1 ? (
          <select className="input" aria-label="Folder" value={folder.path} onChange={(e) => setPicked(e.target.value)}>
            {folders.map((f) => (
              <option key={f.path} value={f.path}>
                {relativeTo(f.path, root) || 'Project folder'}
              </option>
            ))}
          </select>
        ) : null}
        <span className="muted">{files.length < 2 ? 'Only one .env file here: nothing to compare it with.' : 'Names only. Values are never shown here.'}</span>
        <button type="button" className="btn btn--small" onClick={() => void load()}>
          Refresh
        </button>
      </div>
      <table className="tools__table tools__env">
        <thead>
          <tr>
            <th>Name</th>
            {files.map((f, i) => {
              const names = missing(i);
              return (
                <th key={f.path}>
                  <button type="button" className="link" title="Open" onClick={() => void openFile(f.path)}>
                    {f.name}
                  </button>
                  {names.length > 0 ? (
                    <button type="button" className="btn btn--small" title={`Adds ${names.join(', ')} without values. Not saved until you save it.`} onClick={() => void add(f, names)}>
                      Add {names.length} missing
                    </button>
                  ) : null}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <td className="tools__port">{r.name}</td>
              {r.states.map((s, i) => (
                <td key={i} className={`is-${s}`}>
                  {SAY[s]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
