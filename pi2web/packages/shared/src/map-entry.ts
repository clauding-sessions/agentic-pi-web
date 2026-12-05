// A map entry that is created the first time it is asked for.

/** The value `map` holds for `key`; `create` makes and stores it the first time. */
export function entryOf<K, V>(map: Map<K, V>, key: K, create: () => V): V {
  let value = map.get(key);
  if (value === undefined) {
    value = create();
    map.set(key, value);
  }
  return value;
}
