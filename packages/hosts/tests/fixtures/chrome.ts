import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const chrome = process.env.CHROME_BIN;
export const hasChrome = Boolean(chrome);

export function chromeArgs(page: string, ...flags: string[]): string[] {
  return [
    '--headless=new', '--no-first-run', '--disable-background-networking',
    ...flags,
    // A fresh profile alone can still trigger a macOS Keychain prompt under a temporary HOME.
    '--use-mock-keychain', '--password-store=basic',
    '--user-data-dir=' + path.join(path.dirname(page), 'chrome'), '--dump-dom', pathToFileURL(page).href,
  ];
}

export function dumpDom(page: string, timeout: number, ...flags: string[]): string {
  if (!chrome) throw new Error('Set CHROME_BIN to run browser probes');
  return execFileSync(chrome, chromeArgs(page, ...flags), { encoding: 'utf8', timeout, stdio: 'pipe' });
}
