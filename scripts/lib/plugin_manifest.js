'use strict';
// The plugin's own manifest, wherever the host build put it. `main` keeps it at
// .claude-plugin/plugin.json; the Codex build moves it to .codex-plugin/plugin.json and
// deletes the Claude copy (hosts/codex/host.json). Every script that reads the plugin's
// name or version goes through here, so a host that moves the manifest never breaks a
// script that hardcoded one path. hosts/codex/host.json forbids any other reader.

const fs = require('fs');
const path = require('path');

const MANIFEST_DIRS = ['.claude-plugin', '.codex-plugin'];

// First manifest that exists under pluginRoot; the Claude path when none does, so an
// error message names the path a reader expects on main.
function manifestPath(pluginRoot) {
  for (const dir of MANIFEST_DIRS) {
    const file = path.join(pluginRoot, dir, 'plugin.json');
    if (fs.existsSync(file)) return file;
  }
  return path.join(pluginRoot, MANIFEST_DIRS[0], 'plugin.json');
}

// Parsed manifest; throws when it is missing or not JSON.
function readPluginManifest(pluginRoot) {
  return JSON.parse(fs.readFileSync(manifestPath(pluginRoot), 'utf8'));
}

module.exports = { MANIFEST_DIRS, manifestPath, readPluginManifest };
