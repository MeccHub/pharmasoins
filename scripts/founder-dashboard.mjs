import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { validateRelayConfig } from '../relay/config.mjs';
import { startRelay } from '../relay/server.mjs';

export async function startFounderDashboard({ passphrase, port = 27976 } = {}) {
  if (typeof passphrase !== 'string' || !passphrase) throw new Error('founder-dashboard-passphrase-required');
  const host = '127.0.0.1';
  const config = validateRelayConfig({
    stateDir: os.tmpdir(),
    host,
    port,
    publicOrigin: `http://${host}:${port}`,
    allowPatientHandoff: true,
    allowPharmacyDashboard: true,
  }, { allowLocalOrigin: true });
  return startRelay({ ...config, databaseFile: ':memory:' }, { founderPassphrase: passphrase });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const passphrase = process.env.PHARMASOINS_FOUNDER_PASSPHRASE;
  delete process.env.PHARMASOINS_FOUNDER_PASSPHRASE;
  try {
    const relay = await startFounderDashboard({ passphrase });
    console.log('Private test ready at http://127.0.0.1:27976/preparation.html and http://127.0.0.1:27976/tableau.html');
    process.once('SIGINT', () => { void relay.close(); });
    process.once('SIGTERM', () => { void relay.close(); });
  } catch (error) {
    console.error(`Private test could not start (${error.code || error.message}).`);
    process.exitCode = 1;
  }
}
