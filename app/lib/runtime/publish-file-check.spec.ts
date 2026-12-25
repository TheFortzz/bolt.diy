import { describe, expect, it } from 'vitest';
import { checkPublishFiles, collectProjectFilePaths, isAllowedPublishFile } from './publish-file-check';

describe('publish file type check', () => {
  it('allows HTML, CSS, and JavaScript files', () => {
    const result = checkPublishFiles([
      'index.html',
      'pages/about.htm',
      'styles/main.css',
      '/home/project/src/game.js',
      'src/module.mjs',
      'scripts/tool.cjs',
    ]);

    expect(result.ok).toBe(true);
    expect(result.rejected).toEqual([]);
    expect(result.error).toBe('');
    expect(isAllowedPublishFile('GAME.JS')).toBe(true);
  });

  it('rejects shell scripts, files without extension, binaries, and images', () => {
    const result = checkPublishFiles([
      'index.html',
      'game.js',
      'deploy.sh',
      'tools/run.bash',
      'Makefile',
      'sprites/hero.png',
      'assets/data.bin',
    ]);

    expect(result.ok).toBe(false);
    expect(result.rejected).toEqual(['data.bin', 'deploy.sh', 'hero.png', 'Makefile', 'run.bash']);
    expect(result.error).toBe(
      [
        'Game rejected: only HTML, CSS, and JavaScript files are allowed.',
        'Remove these files and publish again: data.bin, deploy.sh, hero.png, Makefile, run.bash.',
        'Why: games run inside the browser sandbox. Shell scripts, executables, and other file types are not allowed.',
      ].join('\n'),
    );
  });

  it('collects project file paths and skips directory entries', () => {
    const paths = collectProjectFilePaths(
      {
        'index.html': { type: 'file', content: '<html></html>' },
        src: { type: 'directory' },
        'run.sh': { type: 'file', content: 'echo hi' },
      },
      ['assets/sprite.png'],
    );

    expect(paths).toEqual(['index.html', 'run.sh', 'assets/sprite.png']);
  });
});
