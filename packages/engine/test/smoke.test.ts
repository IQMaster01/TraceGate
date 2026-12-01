import { expect, test } from 'vitest'
import * as engine from '../src/index.js'

test('the engine exposes the native trace schema version', () => {
  expect(engine).toHaveProperty('TRACE_SCHEMA_VERSION', '1.0')
})
