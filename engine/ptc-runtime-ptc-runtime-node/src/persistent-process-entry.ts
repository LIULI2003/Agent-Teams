/** Private built entry for retained Node evaluations. */
import { openInheritedControlChannel } from '../../subprocess-subprocess/src/control.ts'
import { runPersistentMain } from './persistent-process.ts'

void runPersistentMain(openInheritedControlChannel(), Number(process.argv[2]), process)
