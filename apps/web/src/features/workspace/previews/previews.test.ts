import { describe, expect, it } from 'vitest';
import { hasColours, readColours } from './ansi.ts';
import { readTable } from './csv.ts';
import { previewOf } from './kinds.ts';
import { readNotebook } from './notebook.ts';

const options = { path: 'a.csv', limit: 10, complete: true };

describe('a table', () => {
  it('reads quotes, separators and new lines inside of fields', () => {
    const text = '\uFEFFname,said\r\n"Ada, A.","one ""two""\nthree"\r\n\r\nBo,\r\n';
    expect(readTable(text, options)).toEqual({
      header: ['name', 'said'],
      rows: [
        ['Ada, A.', 'one "two"\nthree'],
        ['Bo', ''],
      ],
      more: false,
    });
  });

  it('finds other separators', () => {
    expect(readTable('a;b\n1,5;2', options).rows).toEqual([['1,5', '2']]);
    expect(readTable('a,b\tc', { ...options, path: 'a.tsv' }).header).toEqual(['a,b', 'c']);
  });

  it('stops at the limit, and leaves out a row that is cut off', () => {
    expect(readTable('n\n1\n2\n3\n', { ...options, limit: 2 })).toMatchObject({
      rows: [['1'], ['2']],
      more: true,
    });
    expect(readTable('n\n1\n2', { ...options, complete: false })).toMatchObject({
      rows: [['1']],
      more: true,
    });
    expect(readTable('n\n1\n2\n', { ...options, limit: 2 }).more).toBe(false);
  });
});

describe('colours of a terminal', () => {
  const pieces = (text: string) =>
    readColours(text).map((line) => line.map(({ text, color, bold }) => [text, color, bold]));

  it('reads styles over lines, until they end', () => {
    expect(pieces('\x1b[1;31mfailed\nagain\x1b[0m ok')).toEqual([
      [['failed', 1, true]],
      [
        ['again', 1, true],
        [' ok', null, false],
      ],
    ]);
  });

  it('knows bright ones, the 256 and any other', () => {
    expect(pieces('\x1b[92ma\x1b[38;5;208mb\x1b[38;2;1;2;3mc\x1b[39md')).toEqual([
      [
        ['a', 10, false],
        ['b', 'rgb(255 135 0)', false],
        ['c', 'rgb(1 2 3)', false],
        ['d', null, false],
      ],
    ]);
    // Never a style that somebody else wrote.
    expect(pieces('\x1b[38;2;1;2mx')).toEqual([[['x', null, false]]]);
  });

  it('leaves out what a text cannot do, and shows the last state of a line', () => {
    expect(pieces('\x1b]0;title\x07\x1b[2K10%\r50%\r100%\r\ndone')).toEqual([
      [['100%', null, false]],
      [['done', null, false]],
    ]);
    expect([hasColours('\x1b[32mok'), hasColours('[32mok')]).toEqual([true, false]);
  });
});

describe('a notebook', () => {
  it('shows cells with the best form of each output, and never HTML', () => {
    const notebook = {
      nbformat: 4,
      cells: [
        { cell_type: 'markdown', source: ['# Title\n', 'text'] },
        {
          ...{ cell_type: 'code', source: 'plot()', execution_count: 3 },
          outputs: [
            { output_type: 'stream', name: 'stdout', text: ['a\n', 'b'] },
            { output_type: 'execute_result', data: { 'text/html': '<b>1</b>', 'text/plain': '1' } },
            { output_type: 'display_data', data: { 'image/png': 'aGk=\n', 'text/plain': 'x' } },
            { output_type: 'display_data', data: { 'image/png': '"><script>', 'text/html': '<i>' } },
            { output_type: 'error', ename: 'ValueError', evalue: 'no', traceback: [] },
            { output_type: 'of the future' },
          ],
        },
        { cell_type: 'of the future' },
      ],
    };
    expect(readNotebook(JSON.stringify(notebook))).toEqual({
      language: 'python',
      cells: [
        { kind: 'markdown', source: '# Title\ntext', count: null, outputs: [] },
        {
          ...{ kind: 'code', source: 'plot()', count: 3 },
          outputs: [
            { kind: 'text', text: 'a\nb' },
            { kind: 'text', text: '1' },
            { kind: 'picture', url: 'data:image/png;base64,aGk=' },
            { kind: 'nothing', type: 'image/png' },
            { kind: 'error', text: 'ValueError: no' },
          ],
        },
      ],
    });
  });

  it('is not made from anything else', () => {
    expect([readNotebook('{'), readNotebook('{}'), readNotebook('[]')]).toEqual([null, null, null]);
  });
});

describe('how a file is shown', () => {
  it.each([
    ['a.html', 'text', 'text/html', 'page'],
    ['a.svg', 'text', 'image/svg+xml', 'drawing'],
    ['a.mp4', 'binary', 'video/mp4', 'video'],
    ['a.mp3', 'binary', 'audio/mpeg', 'audio'],
    ['a.docx', 'binary', 'application/octet-stream', 'none'],
    // The name of a file does not make text of it.
    ['a.html', 'binary', 'application/octet-stream', 'none'],
    ['a.ts', 'text', 'text/plain', null],
  ] as const)('knows %s (%s)', (path, kind, mediaType, preview) => {
    expect(previewOf({ path, kind, mediaType }, '')).toBe(preview);
  });
});
