#!/usr/bin/env node
// Backward-compatible wrapper around Herdr's standalone ledger v2 WebDAV sync.
// Never writes to ~/.cc-switch/cc-switch.db.
import { realpath } from "node:fs/promises";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { defaultDataDir, sanitizeMachineName } from "../ledger/schema.mjs";
import { readSyncConfig, runConfiguredWebdavSync, writeSyncConfig } from "../ledger/sync.mjs";
import { parsePropfindFiles } from "../ledger/transport.mjs";

export { parsePropfindFiles, readSyncConfig, writeSyncConfig };
export const sanitizeMachine = sanitizeMachineName;

export async function runWebdavSync(home = os.homedir(), options = {}) {
  const dataDir = options.dataDir ?? defaultDataDir(home);
  return runConfiguredWebdavSync({ dataDir, home, force: options.force === true });
}

async function isMain() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return (await realpath(entry)) === (await realpath(fileURLToPath(import.meta.url)));
  } catch {
    return false;
  }
}

if (await isMain()) {
  await import("../ledger/cli.mjs");
}
