import { strToU8, zipSync } from 'fflate';
import { expect, test, vi } from 'vitest';
import { readAuthoringReference } from '../src/authoring/reference.js';

const archive = (files: Record<string, Uint8Array>) => Buffer.from(zipSync(files));

test('reads generic ZIP listings and a named UTF-8 member without the execution environment', async () => {
  const zip = archive({ '资料/岗位.md': strToU8('负责技能管理'), 'data/raw.bin': Uint8Array.of(0, 0xff) });
  expect(await readAuthoringReference('bundle.ZIP', zip)).toEqual({ name: 'bundle.ZIP', totalEntries: 2,
    entries: [{ path: '资料/岗位.md', size: 18 }, { path: 'data/raw.bin', size: 2 }] });
  expect(await readAuthoringReference('bundle.ZIP', zip, '资料/岗位.md')).toMatchObject({ text: '负责技能管理' });
  await expect(readAuthoringReference('bundle.ZIP', zip, 'absent')).rejects.toThrow('没有此成员');
  await expect(readAuthoringReference('bundle.ZIP', zip, 'data/raw.bin')).rejects.toThrow('UTF-8');
});

test('paginates a long Unicode text and the archive listing', async () => {
  const text = '明'.repeat(11999) + '🔍' + '资料';
  const first = await readAuthoringReference('text.txt', Buffer.from(text));
  const second = await readAuthoringReference('text.txt', Buffer.from(text), undefined, first.nextOffset);
  if (!('text' in first && 'text' in second)) throw new Error('Expected two text pages');
  expect(first.text + second.text).toBe(text);
  const zip = archive(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [i + '.md', strToU8('')])));
  const page = await readAuthoringReference('bundle.zip', zip);
  const last = await readAuthoringReference('bundle.zip', zip, undefined, page.nextOffset);
  if (!('entries' in page && 'entries' in last)) throw new Error('Expected two directory pages');
  expect(page.entries).toHaveLength(32);
  expect(last.entries).toHaveLength(8);
});

test('validates every member path even if a safe member is requested first', async () => {
  await expect(readAuthoringReference('zip.zip', archive({ 'safe.md': strToU8('good'), '../bad': strToU8('bad') }), 'safe.md')).rejects.toThrow();
  await expect(readAuthoringReference('zip.zip', Buffer.from('broken'))).rejects.toThrow();
  await expect(readAuthoringReference('text.txt', Buffer.from('a\0b'))).rejects.toThrow();
  await expect(readAuthoringReference('text.txt', Buffer.from('text'), 'member')).rejects.toThrow();
});

test.each(['pdf', 'docx', 'xlsx'])('sends only selected %s bytes to the fixed document helper', async extension => {
  const data = Buffer.from('fixture contents');
  const member = 'refs/data.' + extension;
  const zip = archive({ [member]: data });
  const runFileHelper = vi.fn(async () => Buffer.from(JSON.stringify({ text: '内容' })));
  const { signal } = new AbortController();
  expect(await readAuthoringReference('references.zip', zip, member, 7, { runFileHelper }, signal)).toEqual({
    name: 'references.zip', member, offset: 7, text: '内容',
  });
  expect(runFileHelper).toHaveBeenCalledWith(['-c', expect.any(String), '.' + extension, '7', '12000'], data, signal, expect.any(Number));
  await expect(readAuthoringReference(member, data)).rejects.toThrow('执行环境');
});
