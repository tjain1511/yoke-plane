import { expect, it } from 'vitest';
import { changeDirectory, directoriesAbove, joined } from './paths.ts';

it('knows the directories above a file', () => {
  expect(directoriesAbove('a/b/c.ts')).toEqual(['a', 'a/b']);
  expect(directoriesAbove('c.ts')).toEqual([]);
  expect(joined('', 'src', 'a.ts')).toBe('src/a.ts');
});

it('types the way to a directory, and never what could run something else', () => {
  expect(changeDirectory("/workspace/it's $(here)")).toBe(
    String.raw`cd -- '/workspace/it'\''s $(here)'` + '\r',
  );
  expect(changeDirectory('/workspace/a\u0003rm -rf b')).toBeNull();
  expect(changeDirectory('/workspace/a\rb')).toBeNull();
  expect(changeDirectory('/workspace/a\u001bb')).toBeNull();
});
