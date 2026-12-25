// The program `queue plugin remote` starts (bundled as plugins/remote.cjs of the queue-cli package).
import { remoteMain } from './remoteMain.js';

process.exit(remoteMain(process.argv.slice(2).filter((word) => word !== '--cli-foreground' && word !== '--cli-background'), { io: { stdout: process.stdout, stderr: process.stderr } }));
