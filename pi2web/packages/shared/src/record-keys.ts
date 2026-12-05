// Copies of an object with one optional key set or removed: how state that is
// a plain object changes without mutating it.

/** The keys `T` may lack: every key of a record, the optional ones of an interface. */
export type OptionalKey<T> = { [P in keyof T]-?: Record<never, never> extends Pick<T, P> ? P : never }[keyof T];

/** A copy of `record` without `key`. */
export function withoutKey<T extends object, K extends OptionalKey<T>>(record: T, key: K): T {
  const { [key]: _removed, ...rest } = record;
  // Only a key T may lack is removed, so what is left is still a T.
  return rest as T;
}

/** A copy of `record` with `key` set to `value`, or without `key` when `value` is undefined. */
export function withKey<T extends object, K extends OptionalKey<T>>(record: T, key: K, value: T[K] | undefined): T {
  return value === undefined ? withoutKey(record, key) : { ...record, [key]: value };
}

/** A copy of `record` without the keys that hold undefined. */
export function withoutUndefined<T extends object>(record: T): T {
  // A key that holds undefined reads the same once it is left out.
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined)) as T;
}
