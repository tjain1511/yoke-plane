import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

execFileSync(
  'remotion',
  [
    'render',
    'src/index.jsx',
    'Sessions',
    'dist/sessions.mp4',
    '--browser-executable=' + chromium.executablePath(),
    '--codec=h264',
    '--image-format=png',
    '--crf=12',
    '--concurrency=2',
    '--overwrite',
  ],
  { stdio: 'inherit' },
);
