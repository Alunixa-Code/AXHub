'use strict';
const { execFile } = require('node:child_process');

function repairSharedHistory(binary, home) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, AXHUB_MODE: '1', CODEX_HOME: home };
    delete env.AXHUB_CONTROL_URL;
    delete env.AXHUB_CONTROL_TOKEN;
    execFile(binary, ['--axhub-repair-shared-history'], {
      env, windowsHide: true, timeout: 180000, maxBuffer: 1024 * 1024,
    }, (error, stdout) => {
      if (error) {
        // The native repair journal and backups retain recovery details locally.
        reject(new Error('Shared history repair could not finish. Retry from Runtime settings.'));
        return;
      }
      try {
        const result = JSON.parse(stdout.trim());
        if (!['files_scanned', 'files_repaired', 'database_rows_repaired', 'busy', 'parse_errors']
          .every(key => Number.isSafeInteger(result[key]) && result[key] >= 0))
          throw new Error('Invalid repair result');
        resolve(result);
      } catch { reject(new Error('Shared history repair returned an invalid result')); }
    });
  });
}
module.exports = { repairSharedHistory };
