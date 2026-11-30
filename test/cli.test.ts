import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const cli = fileURLToPath(new URL('../dist/cli.mjs', import.meta.url));
const config = fileURLToPath(new URL('../examples/mjml-tailwind.config.json', import.meta.url));
let dir: string;

const run = (args: string[], input?: string) =>
  spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    ...(input === undefined ? {} : { input }),
  });

beforeAll(() => {
  if (!existsSync(cli)) throw new Error('dist/cli.mjs is missing: run `npm run build` first.');
  dir = mkdtempSync(join(tmpdir(), 'mjml-tailwind-cli-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('CLI', () => {
  it('prints help', () => {
    const out = run(['--help']);
    expect(out.status).toBe(0);
    expect(out.stdout).toContain('mjml-tailwind theme');
  });

  it('rewrites a file to stdout', () => {
    const file = join(dir, 'in.mjml');
    writeFileSync(
      file,
      '<mjml><mj-body><mj-section class="bg-brand"><mj-column/></mj-section></mj-body></mjml>',
    );
    const out = run([file, '--config', config]);
    expect(out.status).toBe(0);
    expect(out.stdout).toBe(
      '<mjml support-dark-mode="true"><mj-body><mj-section background-color="#0a7c5c" background-color--dark="#34d399"><mj-column/></mj-section></mj-body></mjml>',
    );
  });

  it('reads stdin, writes -o, and renders HTML with --html', () => {
    const output = join(dir, 'out.html');
    const out = run(
      ['-o', output, '--html'],
      '<mjml><mj-body><mj-section class="bg-red-500"><mj-column><mj-text>x</mj-text></mj-column></mj-section></mj-body></mjml>',
    );
    expect(out.status).toBe(0);
    expect(readFileSync(output, 'utf8')).toContain('background:#fb2c36');
  });

  it('exits 1 with file:line:col diagnostics on errors', () => {
    const file = join(dir, 'bad.mjml');
    writeFileSync(file, '<mjml>\n<mj-body>\n<mj-text class="text-nope">x</mj-text>\n</mj-body>\n</mjml>');
    const out = run([file]);
    expect(out.status).toBe(1);
    expect(out.stderr).toContain(`${file}:3:17 error unknown-class`);
    expect(out.stdout).toBe('');
  });

  it('with --strict, exits 1 on warnings', () => {
    const file = join(dir, 'warn.mjml');
    writeFileSync(
      file,
      '<mjml><mj-body><mj-section background-color="#000000" class="bg-white"><mj-column/></mj-section></mj-body></mjml>',
    );
    expect(run([file]).status).toBe(0);
    expect(run([file, '--strict']).status).toBe(1);
  });

  it('prints the theme CSS for editors', () => {
    const out = run(['theme', '--config', config]);
    expect(out.status).toBe(0);
    expect(out.stdout).toContain('@import "tailwindcss";');
    expect(out.stdout).toContain('--color-brand: #0a7c5c;');
    expect(out.stdout).toContain('@custom-variant mobile (@media (max-width: 479px));');
  });
});
