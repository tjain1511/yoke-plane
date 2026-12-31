import { describe, expect, it } from 'vitest';
import { fileTypeOf, pageTypeOf } from './files.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

describe('the type of a file', () => {
  it.each([
    ['notes.md', '# Hello', 'markdown', 'text/markdown'],
    ['a/b.ts', 'export {}', 'text', 'text/plain'],
    ['data.json', '{}', 'text', 'application/json'],
    ['drawing.svg', '<svg/>', 'text', 'image/svg+xml'],
    ['Makefile', 'all:', 'text', 'text/plain'],
    ['empty', '', 'text', 'text/plain'],
    ['paper.pdf', '%PDF-1.7 \0', 'pdf', 'application/pdf'],
    ['bundle.zip', 'PK\0\0', 'binary', 'application/zip'],
    ['core', '\0\0', 'binary', 'application/octet-stream'],
    ['clip.mp4', '\0\0\0 ftypisom', 'binary', 'video/mp4'],
    ['clip.mov', '\0\0\0 ftypqt  ', 'binary', 'video/quicktime'],
    ['voice.m4a', '\0\0\0 ftypM4A ', 'binary', 'audio/mp4'],
    ['photo.avif', '\0\0\0 ftypavif', 'image', 'image/avif'],
    ['beep.wav', 'RIFF\0\0\0\0WAVEfmt ', 'binary', 'audio/wav'],
    ['song.ogg', 'OggS\0', 'binary', 'audio/ogg'],
    ['song.mp3', 'ID3\u0003', 'binary', 'audio/mpeg'],
    // The name alone makes no video.
    ['fake.mp4', '\0\0', 'binary', 'application/octet-stream'],
  ])('reads %s', (path, content, fileKind, mediaType) => {
    expect(fileTypeOf(path, bytes(content))).toEqual({ fileKind, mediaType });
  });

  it('goes by the bytes and not by the name', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
    expect(fileTypeOf('page.html', jpeg)).toEqual({ fileKind: 'image', mediaType: 'image/jpeg' });
    expect(fileTypeOf('picture.png', bytes('<script>'))).toMatchObject({ fileKind: 'text' });
    expect(fileTypeOf('readme.md', bytes('\0'))).toMatchObject({ fileKind: 'binary' });
  });
});

describe('what a page may load', () => {
  it.each([
    ['a/style.CSS', 'text/css; charset=utf-8'],
    ['font.woff2', 'font/woff2'],
    ['archive.zip', null],
    ['.env', null],
    ['Makefile', null],
    ['x.constructor', null],
  ])('knows %s', (path, type) => {
    expect(pageTypeOf(path)).toBe(type);
  });
});
