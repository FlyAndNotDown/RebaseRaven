import { useLayoutEffect, useState } from "react";
import { useSyncExternalStoreWithSelector } from "use-sync-external-store/with-selector";

export interface Store<T> {
  get: () => T;
  set: (next: T) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createStore<T>(initial: T): Store<T> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set: (next) => {
      if (next === state) return;
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function shallowEqual<T extends object>(left: T, right: T) {
  const keys = Object.keys(left) as (keyof T)[];
  return keys.length === Object.keys(right).length && keys.every(
    (key) => Object.prototype.hasOwnProperty.call(right, key) && Object.is(left[key], right[key]),
  );
}

/** Keep context identity stable and publish only committed renders. */
export function usePublishedStore<T extends object>(value: T) {
  const [store] = useState(() => createStore(value));
  useLayoutEffect(() => {
    const previous = store.get();
    if (previous !== value && !shallowEqual(previous, value)) store.set(value);
  }, [store, value]);
  return store;
}

export function useStoreSelector<T, R>(store: Store<T>, select: (state: T) => R, equal?: (a: R, b: R) => boolean) {
  return useSyncExternalStoreWithSelector(store.subscribe, store.get, store.get, select, equal);
}

export function useStorePick<T extends object, K extends keyof T>(store: Store<T>, keys: readonly K[]): Pick<T, K> {
  return useStoreSelector(store, state => {
    const picked = {} as Pick<T, K>;
    for (const key of keys) picked[key] = state[key];
    return picked;
  }, shallowEqual);
}
