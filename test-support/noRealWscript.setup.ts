// Vitest setup file (a package lists it in setupFiles): no test of the package launches a real wscript.exe, see noRealWscript.ts.
import { forbidRealWscript } from './noRealWscript.js';

forbidRealWscript();
