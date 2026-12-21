import { create } from 'zustand';

export interface Choice {
  id: string;
  label: string;
  primary?: boolean;
  danger?: boolean;
}

export type DialogRequest =
  | { kind: 'choice'; title: string; message?: string; choices: Choice[]; resolve: (id: string | null) => void }
  | {
      kind: 'text';
      title: string;
      message?: string;
      initial: string;
      /** Number of leading characters to pre-select (e.g. file name without extension). */
      selectLength?: number;
      validate?: (value: string) => string | null;
      resolve: (value: string | null) => void;
    };

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

interface DialogState {
  current: DialogRequest | null;
}

export const useDialogStore = create<DialogState>()(() => ({ current: null }));

function open(req: DialogRequest): void {
  const prev = useDialogStore.getState().current;
  prev?.resolve(null);
  useDialogStore.setState({ current: req });
}

export function closeDialog(): void {
  useDialogStore.setState({ current: null });
}

export function askChoice(opts: DistributiveOmit<Extract<DialogRequest, { kind: 'choice' }>, 'resolve' | 'kind'>): Promise<string | null> {
  return new Promise((resolve) => open({ ...opts, kind: 'choice', resolve }));
}

export function askText(opts: DistributiveOmit<Extract<DialogRequest, { kind: 'text' }>, 'resolve' | 'kind'>): Promise<string | null> {
  return new Promise((resolve) => open({ ...opts, kind: 'text', resolve }));
}
