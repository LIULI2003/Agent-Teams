import { Service } from '../../../../../../../cordis/src/index.ts'

/** Service whose public annotations are intentionally absent. */
export class WritableService extends Service {
  value = 1

  echo(input = 'value') {
    return input
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    writable: WritableService
  }
}

export default WritableService
