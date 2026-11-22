/** Minimal concrete Session query for tests that exercise only corpus and point reads. */

import SessionQueryEngine from '../../session-query-session-query/lib/index.js'

/** Session query implementation whose search faces are intentionally unavailable. */
export class TestSessionQuery extends SessionQueryEngine {
  override searchSessions(): Promise<never> {
    return Promise.reject(new Error('session search is not configured in this test'))
  }

  override searchEvents(): Promise<never> {
    return Promise.reject(new Error('event search is not configured in this test'))
  }
}
