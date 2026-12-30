// electron-builder configuration for the pendpost desktop app (Linux and Windows).
//
// The version is the root package.json's, injected at build time, so this folder's
// package.json holds no copy that could drift.
//
// The server payload is the SAME allowlisted bundle the macOS app ships
// (packaging/desktop/build-bundle.mjs): run it first with --out build/desktop-<linux|win>.
//
// MICROSOFT STORE. The `appx` target must carry the identity Partner Center reserved
// for pendpost (Product management > Product identity). The values are printed in every
// published package, so they are repository VARIABLES, not secrets. Microsoft re-signs a
// Store submission, so no certificate is needed. Unset = the workflow builds no appx.
const path = require('node:path');
const { version } = require('../../../package.json');

const repoRoot = path.resolve(__dirname, '..', '..', '..');
// Host platform = target platform: the release workflow builds each app on its own system.
const staging = process.platform === 'win32' ? 'desktop-win' : 'desktop-linux';

module.exports = {
  appId: 'com.pendpost.desktop',
  productName: 'pendpost',
  copyright: 'Copyright Nomadik GmbH. MIT licensed.',
  extraMetadata: { version },
  directories: { output: 'out', buildResources: 'assets' },
  files: ['main.mjs', 'lib.mjs', 'package.json', 'assets/icon.png'],
  extraResources: [{ from: path.join(repoRoot, 'build', staging, 'runtime'), to: 'runtime', filter: ['**/*'] }],
  asar: true,
  // The default AppImage runtime needs libfuse2, which current distributions no longer
  // install. This one carries it, and turns Chromium's sandbox off only where the system
  // forbids the user namespaces it needs (Ubuntu 24.04+, where the .deb is the better pick).
  toolsets: { appimage: '1.0.3' },
  electronLanguages: ['en-US', 'en-GB', 'de'],
  linux: {
    target: ['AppImage', 'deb'],
    icon: 'assets/icon.png',
    category: 'Office',
    // Not `pendpost`: that is the npm CLI's name, and the .deb links this into /usr/bin.
    executableName: 'pendpost-desktop',
    maintainer: 'Nomadik GmbH <hello@pendpost.com>',
    synopsis: 'Local-first social planner with a human approval gate',
  },
  appImage: { artifactName: 'pendpost-linux-x86_64.AppImage' },
  deb: { packageName: 'pendpost-desktop', artifactName: 'pendpost-linux-amd64.deb' },
  win: { target: ['nsis'], icon: 'assets/icon.ico' },
  nsis: {
    oneClick: true,
    perMachine: false,
    artifactName: 'pendpost-windows-setup.exe',
    shortcutName: 'pendpost',
  },
  appx: {
    identityName: process.env.PENDPOST_APPX_IDENTITY_NAME || 'PLACEHOLDER.pendpost',
    publisher: process.env.PENDPOST_APPX_PUBLISHER || 'CN=PLACEHOLDER',
    publisherDisplayName: 'Nomadik GmbH',
    applicationId: 'pendpost',
    displayName: 'pendpost',
    languages: ['en-US', 'de-CH'],
    artifactName: 'pendpost-windows-x64.appx',
  },
};
