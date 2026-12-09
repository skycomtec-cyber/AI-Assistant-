// One backup, in a utility process: copying the data folder and hashing it
// twice is the slowest thing the app does, and on a large folder it would stall
// the main process (and with it the window). The parent writes the audit log.
import { runBackup } from './backup';

type Job = { dataRoot: string; backupRoot: string; reason: string };

process.parentPort.once('message', (event) => {
  const { dataRoot, backupRoot, reason } = event.data as Job;
  const events: [string, string][] = [];
  const result = runBackup({
    dataRoot,
    backupRoot,
    reason,
    log: (name, detail) => events.push([name, detail]),
  });
  process.parentPort.postMessage({ result, events });
});
