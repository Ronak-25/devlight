/** Path helpers for absolute paths returned by the backend (POSIX or Windows separators). */

const SEP_RE = /[\\/]/;

export function separatorOf(path: string): '/' | '\\' {
  return path.includes('\\') && !path.includes('/') ? '\\' : '/';
}

export function baseName(path: string): string {
  const parts = path.split(SEP_RE);
  return parts[parts.length - 1] || path;
}

export function parentPath(path: string): string {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  if (i <= 0) return path.slice(0, i + 1) || path;
  // Keep "C:\" as a root.
  if (i === 2 && path[1] === ':') return path.slice(0, 3);
  return path.slice(0, i);
}

/** True if `path` equals `ancestor` or is inside it. */
export function isWithin(path: string, ancestor: string): boolean {
  if (path === ancestor) return true;
  const sep = separatorOf(ancestor);
  const prefix = ancestor.endsWith(sep) ? ancestor : ancestor + sep;
  return path.startsWith(prefix);
}

export function relativeTo(path: string, root: string): string {
  if (!isWithin(path, root) || path === root) return path === root ? '' : path;
  return path.slice(root.length).replace(/^[\\/]/, '');
}

/** Splits "name.ext" for selecting the base name when renaming. */
export function stemLength(name: string): number {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? dot : name.length;
}

/**
 * Resolves a relative link (`../docs/a.md`, `./b.md`) against a directory, normalising `.` and
 * `..` lexically. Returns null if it climbs above the filesystem root.
 */
export function resolveRelative(dir: string, rel: string): string | null {
  const sep = separatorOf(dir);
  const absolute = /^([A-Za-z]:)?[\\/]/.test(dir);
  const out = dir.split(/[\\/]/).filter((p, i) => p !== '' || i === 0);
  for (const part of rel.split(/[\\/]/)) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length <= 1) return null;
      out.pop();
    } else {
      out.push(part);
    }
  }
  const joined = out.join(sep);
  return absolute && !joined.startsWith(sep) && !/^[A-Za-z]:/.test(joined) ? sep + joined : joined || sep;
}
