// Attempt recordings stay in this browser's IndexedDB until a new session clears them.
const DATABASE = 'chirp-game-voices';
const STORE = 'clips';
let opening;

function open() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return opening;
}

async function transaction(mode, action) {
  const database = await open();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(STORE, mode);
    const result = action(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export function saveClip(key, clip) {
  return transaction('readwrite', store => {
    store.put(clip, key);
  });
}

export function clearClips() {
  return transaction('readwrite', store => {
    store.clear();
  });
}

export function loadClips() {
  return transaction('readonly', store => {
    const clips = new Map();
    store.openCursor().onsuccess = event => {
      const cursor = event.target.result;
      if (!cursor) return;
      clips.set(cursor.key, cursor.value);
      cursor.continue();
    };
    return clips;
  });
}
