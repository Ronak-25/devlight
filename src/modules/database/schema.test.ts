import { describe, expect, it } from 'vitest';
import type { DbResultSet } from '../../types/ipc';
import { parseHistory, withQuery, type PastQuery } from './dbHistory';
import { changesTables, columnsQuery, readTables, rowsQuery, tablesQuery, toCsv, type DbTable } from './schema';

const t = (name: string, schema = ''): DbTable => ({ name, schema, view: false });
const set = (columns: string[], rows: (string | null)[][]): DbResultSet => ({ columns, rows, totalRows: rows.length, truncated: false, affected: null, message: null });

describe('tables', () => {
  it('quotes names as each database does', () => {
    expect(rowsQuery(t('my "x"', 'public'), 'postgres')).toBe('SELECT * FROM "public"."my ""x""" LIMIT 100;');
    expect(rowsQuery(t('a`b', 'shop'), 'mysql')).toBe('SELECT * FROM `shop`.`a``b` LIMIT 100;');
    expect(rowsQuery(t('order'), 'sqlite')).toBe('SELECT * FROM "order" LIMIT 100;');
    expect(rowsQuery(t('a"b'), 'mongo')).toBe('db.getCollection("a\\"b").find().limit(100)');
  });
  it('keeps a name inside its quotes when asking for columns', () => {
    expect(columnsQuery(t("o'x", 'p'), 'postgres')).toContain(`'"p"."o''x"'::regclass`);
    expect(columnsQuery(t("a\\' OR 1", 's'), 'mysql')).toContain("table_name = 'a\\\\'' OR 1'");
    expect(columnsQuery(t("it's"), 'sqlite')).toContain("pragma_table_info('it''s')");
  });
  it('reads the list', () => {
    expect(readTables(set(['s', 'n', 't'], [['public', 'users', 'r'], ['public', 'top', 'v'], [null, 'x', 'VIEW']]))).toEqual([
      { schema: 'public', name: 'users', view: false },
      { schema: 'public', name: 'top', view: true },
      { schema: '', name: 'x', view: true },
    ]);
    expect(tablesQuery({ kind: 'mysql', database: 'shop' })).toContain('DATABASE()');
    expect(changesTables('create table a (id int)')).toBe(true);
    expect(changesTables('select created_at from a')).toBe(false);
  });
});

it('writes CSV that spreadsheets read', () => {
  expect(toCsv(set(['id', 'note'], [['1', 'a, "b"\nc'], ['2', null], ['3', 'é']]))).toBe('\uFEFFid,note\r\n1,"a, ""b""\nc"\r\n2,\r\n3,é\r\n');
});

describe('query history', () => {
  const q = (text: string, on = 1): PastQuery => ({ on, text, at: 1 });
  it('has each query once, newest first', () => {
    let list = withQuery([], q('select 1'));
    list = withQuery(list, q('select 2'));
    list = withQuery(list, q(' select 1 '));
    list = withQuery(list, q('select 1', 2));
    expect(list.map((x) => `${x.on} ${x.text}`)).toEqual(['2 select 1', '1 select 1', '1 select 2']);
  });
  it('writes no passwords down', () => {
    for (const s of ["CREATE USER a IDENTIFIED BY 'x'", "ALTER ROLE a WITH PASSWORD 'x'", 'db.createUser({user:"a",pwd:"x"})', "UPDATE u SET password = 'x'"]) expect(withQuery([], q(s))).toEqual([]);
    expect(withQuery([], q('SELECT password_changed_at FROM users'))).toHaveLength(1);
  });
  it('accepts only what it wrote', () => {
    expect(parseHistory('x')).toEqual([]);
    expect(parseHistory([q('a'), null, { on: 'x' }])).toEqual([q('a')]);
  });
});
