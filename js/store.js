// Sauvegarde de l'avatar dans le navigateur (IndexedDB) : rien ne quitte l'ordinateur.
const DB = 'avatar-local', STORE = 'avatars', KEY = 'courant';

function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); res(req?.result); };
    t.onerror = () => { db.close(); rej(t.error); };
  });
}

export async function saveAvatar(data) {
  return tx('readwrite', s => s.put({ version: 1, ...data }, KEY));
}

export async function loadAvatar() {
  try { return await tx('readonly', s => s.get(KEY)); } catch { return null; }
}

export async function clearAvatar() {
  return tx('readwrite', s => s.delete(KEY));
}
