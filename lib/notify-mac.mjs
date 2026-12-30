// notify-mac.mjs - one macOS notification. Its own module so that every sender (lib/notify.mjs,
// lib/messages.mjs) can use it without importing each other.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { logLine } from './util.mjs';

// macOS attributes every notification to the bundle of the process that posts
// it - and AppleScript's `display notification` ALWAYS posts as Script Editor,
// so an osascript notification shows Script Editor's generic scroll icon, never
// ours. install.sh therefore assembles a pendpost-branded notifier app bundle
// (a re-iconed copy of terminal-notifier) at /Applications/pendpost-notifier.app;
// posting through ITS binary makes the notification carry the pendpost icon and,
// via -sender, open pendpost.app on click. We fall back to osascript when that
// bundle is absent (e.g. terminal-notifier was unavailable at install time) so a
// notification still fires, just with the generic icon.
export const NOTIFIER_BIN = '/Applications/pendpost-notifier.app/Contents/MacOS/terminal-notifier';

export function notifyMac(title, body) {
  if (existsSync(NOTIFIER_BIN)) {
    execFile(
      NOTIFIER_BIN,
      ['-title', title, '-message', body, '-sender', 'pendpost.app', '-group', 'pendpost'],
      (err) => { if (err) logLine('warn', `notification failed: ${err.message}`); },
    );
    return;
  }
  // Fallback: plain AppleScript (generic Script Editor icon). Escape for the
  // AppleScript string literal (quotes + backslashes).
  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  execFile('osascript', ['-e', `display notification "${esc(body)}" with title "${esc(title)}"`], (err) => {
    if (err) logLine('warn', `notification failed: ${err.message}`);
  });
}
