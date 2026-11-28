import { expect, test } from 'vitest'
import { classifyNavigationFailure } from '../../../src/main/navigation/navigation-failure'

test.each([
  [-3, null],
  [-105, 'dns'],
  [-137, 'dns'],
  [-802, 'dns'],
  [-102, 'connection'],
  [-324, 'connection'],
  [-7, 'timeout'],
  [-118, 'timeout'],
  [-803, 'timeout'],
  [-200, 'certificate'],
  [-202, 'certificate'],
  [-219, 'certificate'],
  [-220, 'other'],
  [-311, 'blocked'],
  [-2, 'other']
])('classifica o erro %s como %s', (code, kind) => {
  expect(classifyNavigationFailure(code)).toBe(kind)
})
