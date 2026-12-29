// Where Grout keeps its pairing: the browser's own database on this computer, because it is the only storage that can
// hold a key without the key ever being readable.

import type { Bytes } from "./crypto.ts";

export type Pairing = { id: Bytes; secret: CryptoKey; pairedAt: number };

/** Newest first. There are two only while a new pairing has not connected yet; the old one works until it has. */
export type PairingStore = {
  load(): Promise<Pairing[]>;
  save(pairings: Pairing[]): Promise<void>;
};

const DATABASE = "grout";
const TABLE = "pairing";
const KEY = "pairings";

const done = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

function open(): Promise<IDBDatabase> {
  const request = indexedDB.open(DATABASE, 1);
  request.onupgradeneeded = () => request.result.createObjectStore(TABLE);
  return done(request);
}

export const browserStore: PairingStore = {
  async load() {
    const database = await open();
    try {
      const table = database.transaction(TABLE).objectStore(TABLE);
      return (await done(table.get(KEY))) ?? [];
    } finally {
      database.close();
    }
  },

  async save(pairings) {
    const database = await open();
    try {
      const transaction = database.transaction(TABLE, "readwrite");
      transaction.objectStore(TABLE).put(pairings, KEY);
      await new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      database.close();
    }
  },
};
