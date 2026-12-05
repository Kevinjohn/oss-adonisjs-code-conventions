import { describe } from 'node:test'

if (process.env.CHECK_CHANGED_TEST_ACCOUNTING === '1') {
  describe('changed-file test accounting', () => {})
}
