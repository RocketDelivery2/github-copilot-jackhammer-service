import type { LockPort, Reservation, ReservationPort } from './types.js';

/** Single-process stand-in. It is not shared across hosts and it is not a policy decision. */
export function createMemoryReservations(): ReservationPort & { size(): number } {
  const records = new Map<string, Reservation>();
  return {
    get(nonce) {
      const found = records.get(nonce);
      return found ? { ...found } : undefined;
    },
    insertIfAbsent(record) {
      const current = records.get(record.nonce);
      if (current) return { inserted: false, current: { ...current } };
      records.set(record.nonce, { ...record });
      return { inserted: true, current: { ...record } };
    },
    replace(nonce, next) {
      if (!records.has(nonce) || next.nonce !== nonce) {
        throw new Error('reservation replace requires an existing nonce');
      }
      records.set(nonce, { ...next });
    },
    size() {
      return records.size;
    },
  };
}

/** Non-reentrant same-host lock. A second host needs its own instance, which is the gap. */
export function createMemoryLock(): LockPort {
  const holders = new Map<string, string>();
  return {
    tryAcquire(key, owner) {
      if (holders.has(key)) return { acquired: false };
      holders.set(key, owner);
      return { acquired: true };
    },
    release(key, owner) {
      if (holders.get(key) === owner) holders.delete(key);
    },
  };
}
