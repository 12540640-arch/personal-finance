import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  GoogleAuthProvider,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  runTransaction,
  serverTimestamp,
  updateDoc
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyB5lbW3SS8SolVO4c5-bsILG2Jh68xJxY8",
  authDomain: "personal-finance-9f48a.firebaseapp.com",
  projectId: "personal-finance-9f48a",
  storageBucket: "personal-finance-9f48a.firebasestorage.app",
  messagingSenderId: "649917491018",
  appId: "1:649917491018:web:b84626a4fc4ab03bd803b3"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const collectionPaths = {
  transactions: "transactions",
  holdings: "holdings",
  currencies: "foreignCurrencies",
  liabilities: "liabilities"
};

function userDocument(uid) {
  return doc(db, "users", uid);
}

function recordCollection(uid, collectionName) {
  const path = collectionPaths[collectionName];
  if (!path) throw new Error("不支援的財務資料類型。");
  return collection(db, "users", uid, path);
}

function dateForDisplay(value) {
  if (!value) return "";
  const date = typeof value.toDate === "function" ? value.toDate() : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function recordForDisplay(collectionName, snapshot) {
  const record = { id: snapshot.id, ...snapshot.data() };
  if (collectionName === "liabilities") record.updatedAt = dateForDisplay(record.updatedAt);
  delete record.createdAt;
  return record;
}

function recordForFirestore(record, createdAt) {
  const data = { ...record };
  delete data.id;
  delete data.createdAt;
  delete data.updatedAt;
  data.createdAt = createdAt || serverTimestamp();
  data.updatedAt = serverTimestamp();
  return data;
}

function profileFields(user) {
  const fields = {};
  if (typeof user.displayName === "string" && user.displayName) fields.displayName = user.displayName;
  if (typeof user.email === "string" && user.email) fields.email = user.email;
  return fields;
}

export function observeAuthState(onChange, onError) {
  return onAuthStateChanged(auth, onChange, onError);
}

export async function signInWithGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return signInWithPopup(auth, provider);
}

export function signOutCurrentUser() {
  return signOut(auth);
}

export async function loadUserData(uid) {
  const paths = Object.keys(collectionPaths);
  const [userSnapshot, ...recordSnapshots] = await Promise.all([
    getDoc(userDocument(uid)),
    ...paths.map((name) => getDocs(recordCollection(uid, name)))
  ]);
  const profile = userSnapshot.exists() ? userSnapshot.data() : {};
  const records = {};
  paths.forEach((name, index) => {
    records[name] = recordSnapshots[index].docs.map((snapshot) => recordForDisplay(name, snapshot));
  });
  return {
    cashBalanceTwd: Number.isFinite(profile.cashBalanceTwd) && profile.cashBalanceTwd >= 0
      ? profile.cashBalanceTwd
      : 0,
    transactions: records.transactions,
    holdings: records.holdings,
    currencies: records.currencies,
    liabilities: records.liabilities
  };
}

export async function saveRecord(uid, collectionName, record, id) {
  const targetCollection = recordCollection(uid, collectionName);
  if (!id) {
    const snapshot = await addDoc(targetCollection, recordForFirestore(record));
    return snapshot.id;
  }

  const reference = doc(targetCollection, id);
  const existing = await getDoc(reference);
  if (!existing.exists()) throw new Error("雲端記錄已不存在，請重新載入資料後再試。");
  await updateDoc(reference, recordForFirestore(record, existing.data().createdAt));
  return id;
}

export async function saveCashBalance(uid, amount, user) {
  const reference = userDocument(uid);
  await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(reference);
    const data = {
      cashBalanceTwd: amount,
      updatedAt: serverTimestamp(),
      ...profileFields(user)
    };
    if (!snapshot.exists()) data.createdAt = serverTimestamp();
    transaction.set(reference, data, { merge: true });
  });
}

export async function deleteRecord(uid, collectionName, id) {
  await deleteDoc(doc(recordCollection(uid, collectionName), id));
}

function isSafeDocumentId(id) {
  return typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);
}

function countRecords(data) {
  return data.transactions.length + data.holdings.length + data.currencies.length + data.liabilities.length;
}

export async function importLocalData(uid, user, localData) {
  const collections = ["transactions", "holdings", "currencies", "liabilities"];
  const result = { imported: 0, skipped: 0, failed: 0, cashImported: false, cashSkipped: false };

  for (const collectionName of collections) {
    const seenIds = new Set();
    for (const record of localData[collectionName]) {
      if (!isSafeDocumentId(record.id) || seenIds.has(record.id)) {
        result.skipped += 1;
        continue;
      }
      seenIds.add(record.id);
      try {
        const reference = doc(recordCollection(uid, collectionName), record.id);
        const created = await runTransaction(db, async (transaction) => {
          const existing = await transaction.get(reference);
          if (existing.exists()) return false;
          transaction.set(reference, recordForFirestore(record));
          return true;
        });
        if (created) result.imported += 1;
        else result.skipped += 1;
      } catch (error) {
        result.failed += 1;
        result.errors = result.errors || [];
        result.errors.push(`${collectionName}: ${error.message}`);
      }
    }
  }

  try {
    const reference = userDocument(uid);
    result.cashImported = await runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(reference);
      if (snapshot.exists() && Object.prototype.hasOwnProperty.call(snapshot.data(), "cashBalanceTwd")) return false;
      const data = {
        cashBalanceTwd: localData.cashBalanceTwd,
        updatedAt: serverTimestamp(),
        ...profileFields(user)
      };
      if (!snapshot.exists()) data.createdAt = serverTimestamp();
      transaction.set(reference, data, { merge: true });
      return true;
    });
    result.cashSkipped = !result.cashImported;
  } catch (error) {
    result.failed += 1;
    result.errors = result.errors || [];
    result.errors.push(`cashBalanceTwd: ${error.message}`);
  }

  result.total = countRecords(localData);
  return result;
}
