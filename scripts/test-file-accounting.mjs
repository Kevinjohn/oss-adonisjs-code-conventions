import { describe } from 'node:test'

if (process.env.CHECK_CHANGED_TEST_ACCOUNTING === '1') {
  // Register a suite so Node reports zero tests for empty files instead of a synthetic passing file wrapper.
  describe('changed-file test accounting', () => {})
}
