import { isDeepStrictEqual } from 'node:util'
import { DynsecConflictError } from '@easy-mqtt/dynsec'

// One embedded broker per server. Group membership and role deletion span resources,
// so all admin sessions share the same short write queue. A rejection releases it.
export class ConfigurationQueue {
  private tail = Promise.resolve()
  run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work)
    this.tail = result.then(
      () => {},
      () => {},
    )
    return result
  }
}

export function checkState(matches: boolean, after = false): asserts matches {
  if (!matches)
    throw new DynsecConflictError(
      after ? 'The broker state differs from the requested change. Reload to verify before retrying.' : 'The configuration changed. Reload and review it before saving again.',
    )
}

// Compare only submitted fields. The broker may return collections in priority order.
function canonical(value: unknown) {
  if (!Array.isArray(value)) return value
  return value
    .map((item) => {
      const normalized = { priority: -1, ...item }
      return JSON.stringify(normalized, Object.keys(normalized).sort())
    })
    .sort()
}

function matches(actual: object, expected: object, keys: string[]) {
  return keys.every((key) => {
    const want = Reflect.get(expected, key)
    const got = Reflect.get(actual, key) ?? (Array.isArray(want) ? [] : typeof want === 'boolean' ? false : '')
    return isDeepStrictEqual(canonical(got), canonical(want))
  })
}

export async function modifyChecked<T extends object>(read: () => Promise<T>, patch: Partial<T>, original: Partial<T> | undefined, write: () => Promise<void>) {
  // Passwords are write-only. They never belong in the comparison snapshot.
  const keys = Object.keys(patch).filter((k) => k !== 'password')
  if (keys.length) {
    checkState(original !== undefined && keys.every((k) => Object.hasOwn(original, k)))
    checkState(matches(await read(), original, keys))
  }
  await write()
  if (keys.length) checkState(matches(await read(), patch, keys), true)
}
