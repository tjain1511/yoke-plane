import { describe, expect, it } from 'vitest';
import { fileLinkName, keptAt, parseFileLink, placesOf } from './file-links.ts';

const at = (path: string, line: number | null = null) => ({ path, line });

describe('the target of a link', () => {
  it.each([
    ['/home/agent/work/outputs/test.md', at('/home/agent/work/outputs/test.md')],
    ['file:///srv/work/a.md', at('/srv/work/a.md')],
    ['file://localhost/srv/work/a.md#L3', at('/srv/work/a.md', 3)],
    ['src/app.ts', at('src/app.ts')],
    ['./docs/a.md', at('./docs/a.md')],
    ['app.ts:12', at('app.ts', 12)],
    ['Makefile:7', at('Makefile', 7)],
    ['src/app.ts:12:3', at('src/app.ts', 12)],
    ['src/app.ts:12-20', at('src/app.ts', 12)],
    ['src/app.ts#L12', at('src/app.ts', 12)],
    ['src/app.ts#L12-L20', at('src/app.ts', 12)],
    ['docs/a.md#usage', at('docs/a.md')],
    ['docs/my%20notes.md', at('docs/my notes.md')],
    ['docs/my notes.md', at('docs/my notes.md')],
    ['docs/%C3%BCbersicht-%E6%97%A5%E6%9C%AC.md', at('docs/übersicht-日本.md')],
    ['docs/a%23b.md', at('docs/a#b.md')],
    ['docs/100%.md', at('docs/100%.md')],
  ])('%s is a path', (target, link) => {
    expect(parseFileLink(target)).toEqual(link);
  });

  it.each([
    ...['https://example.test/src/app.ts:12', 'http://localhost:3000/', 'mailto:a@example.test'],
    ...['//example.test/a.md', 'localhost:3000', '127.0.0.1:8080', 'tel:123', 'javascript:alert(1)'],
    ...['data:text/html,x', 'vscode://file/a.ts', '#usage', '', 'file://server/share/a.md'],
    ...['C:\\notes\\a.md', 'C:/notes/a.md', 'file:///C:/notes/a.md', '%5C%5Cserver%5Ca.md', 'a%00.md'],
  ])('%s is none', (target) => {
    expect(parseFileLink(target)).toBeNull();
  });
});

describe('the place of a path', () => {
  const repository = (path: string) => ({
    ...{ path, name: path, branch: 'main', commit: null, base: 'main', uncommitted: 0 },
    ...{ branches: [], remoteBranches: [], unpushed: [] },
  });
  const one = { directory: '/srv/work', repositories: [repository('web')] };
  const two = { directory: '/srv/work/', repositories: [repository('web'), repository('api')] };
  const none = { directory: '/srv/work', repositories: [] };

  it.each([
    ['/srv/work/outputs/a.md', one, ['outputs/a.md']],
    ['/srv/work', one, ['']],
    ['/srv/work/web/../web//src/./a.ts', two, ['web/src/a.ts']],
    ['/srv/work/../secret', one, []],
    ['/srv/workshop/a.md', one, []],
    ['/etc/passwd', one, []],
    ['~/a.md', one, []],
    ['../../../etc/passwd', one, []],
    ['src/a.ts', one, ['web/src/a.ts', 'src/a.ts']],
    ['../outputs/a.md', one, ['outputs/a.md']],
    ['web/src/a.ts', one, ['web/src/a.ts', 'web/web/src/a.ts']],
    ['outputs/a.md', one, ['outputs/a.md', 'web/outputs/a.md']],
    ['src/a.ts', two, ['web/src/a.ts', 'api/src/a.ts', 'src/a.ts']],
    ['./a.md', none, ['a.md']],
  ])('%s', (path, overview, places) => {
    expect(placesOf(at(path), overview)).toEqual(places);
  });

  it('begins at the file that has the link', () => {
    expect(placesOf(at('b.md'), one, 'web/docs')).toEqual(['web/docs/b.md', 'web/b.md', 'b.md']);
  });

  it('is known for an output of an earlier machine', () => {
    const kept = [{ path: 'outputs/a.md' }, { path: 'web/b.md' }];
    expect(keptAt(at('/old/outputs/a.md'), kept)).toBe(kept[0]);
    expect(keptAt(at('/old/web/b.md'), kept)).toBeUndefined();
    expect(keptAt(at('outputs/a.md'), kept)).toBeUndefined();
  });
});

it('names the button after what is on the screen', () => {
  expect(fileLinkName(at('/srv/work/test.md'), 'test.md')).toBe('Open test.md in the workspace');
  expect(fileLinkName(at('src/app.ts', 12), 'the app')).toBe(
    'the app: open app.ts at line 12 in the workspace',
  );
  expect(fileLinkName(at('docs/'), 'docs')).toBe('Open docs in the workspace');
});
