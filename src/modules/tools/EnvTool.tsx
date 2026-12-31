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
  const [gapsOnly, setGapsOnly] = useState(false);
  const gaps = rows.filter((r) => r.states.includes('missing')).length;
  const shown = gapsOnly && gaps > 0 ? rows.filter((r) => r.states.includes('missing')) : rows;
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
        <span className="tools__sum">
          <strong>{rows.length === 1 ? '1 name' : `${rows.length} names`}</strong>
          {files.length < 2 ? <span className="muted">Only one .env file here: nothing to compare it with</span> : gaps > 0 ? <span className="tools__pill is-missing">{gaps} not everywhere</span> : <span className="tools__pill is-set">All files agree</span>}
          {files.length > 1 ? <span className="muted">Values are never shown</span> : null}
        </span>
        {gaps > 0 ? (
          <button type="button" className={`btn btn--small ${gapsOnly ? 'is-on' : ''}`} aria-pressed={gapsOnly} onClick={() => setGapsOnly(!gapsOnly)}>
            Only missing
          </button>
        ) : null}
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
                  <button type="button" className="tools__env-file" title={`Open ${f.name}`} onClick={() => void openFile(f.path)}>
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
          {shown.map((r) => (
            <tr key={r.name} className={r.states.includes('missing') ? 'has-gap' : ''}>
              <td className="tools__env-name" title={r.name}>
                {r.name}
              </td>
              {r.states.map((s, i) => (
                <td key={i}>
                  <span className={`tools__pill is-${s}`}>{SAY[s]}</span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
