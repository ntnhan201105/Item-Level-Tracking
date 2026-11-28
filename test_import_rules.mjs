import fs from 'node:fs';
import assert from 'node:assert/strict';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, query, collection, where, runTransaction, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { createImportService } from './stock-import.mjs';

const rules = fs.readFileSync('firestore.rules', 'utf8');
const oldRules = rules.replace(/allow get: if isInventoryAdmin\(\)\s*&& \(!exists\([\s\S]+?resource\.data\.createdBy == request\.auth\.uid\);/,
  'allow get: if isInventoryAdmin() && resource.data.createdBy == request.auth.uid;');
assert.notEqual(oldRules, rules);
const config = source => ({ projectId: 'demo-item-pos', firestore: { host: '127.0.0.1', port: 8787, rules: source } });
let env = await initializeTestEnvironment(config(oldRules));
try {
  const db = env.authenticatedContext('admin', { inventoryAdmin: true }).firestore();
  await assertFails(getDoc(doc(db, 'import_batches', 'WEB-regression')));
  console.log('REPRODUCED: old rules deny admin read of a missing import batch.');
} finally { await env.cleanup(); }

env = await initializeTestEnvironment(config(rules));
try {
  await env.clearFirestore();
  const owner = { uid: 'admin', email: 'test@example.test' };
  const db = env.authenticatedContext(owner.uid, { inventoryAdmin: true }).firestore();
  const service = createImportService({ db, doc, getDoc, runTransaction, serverTimestamp });
  assert.equal((await assertSucceeds(getDoc(doc(db, 'import_batches', 'WEB-regression')))).exists(), false);
  const rows = [{ sku: 'PIN1', name: 'Pin 1', price: 10000, quantity: 201 }];
  await assertSucceeds(service.reserve('WEB-regression', rows, owner));
  let batch = await assertSucceeds(service.nextChunk('WEB-regression', owner));
  assert.equal(batch.completedCount, 100);
  await assertSucceeds(service.reserve('WEB-regression', rows, owner));
  batch = await assertSucceeds(service.nextChunk('WEB-regression', owner));
  batch = await assertSucceeds(service.nextChunk('WEB-regression', owner));
  assert.equal(batch.status, 'COMPLETE');
  assert.equal(batch.completedCount, 201);
  assert.equal((await getDoc(doc(db, 'counters', 'PIN1'))).data().nextNumber, 202);
  assert.equal((await getDocs(collection(db, 'items'))).size, 201);
  assert.equal((await assertSucceeds(getDocs(query(collection(db, 'import_batches'), where('createdBy', '==', 'admin'))))).size, 1);
  const other = env.authenticatedContext('other', { inventoryAdmin: true }).firestore();
  await assertFails(getDoc(doc(other, 'import_batches', 'WEB-regression')));
  await assertFails(getDocs(collection(db, 'import_batches')));
  const seller = env.authenticatedContext('OXMh8A90nuMFlYH6FXtET1KJGqS2').firestore();
  await assertFails(getDoc(doc(seller, 'import_batches', 'WEB-not-created')));
  await assertFails(setDoc(doc(seller, 'items', 'PIN1-9999'), { itemId: 'PIN1-9999', status: 'IN_STOCK', orderId: null }));
  await assertSucceeds(updateDoc(doc(seller, 'items', 'PIN1-0001'), { status: 'SOLD' }));
  await assertSucceeds(updateDoc(doc(seller, 'items', 'PIN1-0001'), { status: 'IN_STOCK' }));
  const anonymous = env.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(anonymous, 'import_batches', 'WEB-not-created')));
  console.log('PASS: corrected rules allow 201-item import/resume and owner history; reject unauthorized/cross-owner access; retain seller sale/restock updates.');
} finally { await env.cleanup(); }
