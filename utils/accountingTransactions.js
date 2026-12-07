// Accounting > Transactions - a real request: "add a subpage called
// transactions. Here we can link our bank account securely and track
// all purchases that happen." No bank-integration provider exists
// anywhere in this app (confirmed by grep - no Plaid/Yodlee/Stripe
// wiring); the answered scoping question was manual entry for now, with
// a real bank feed deferred until a provider is chosen. Receipts reuse
// the same private-bucket + proxy-download shape utils/familySchool.js's
// own saveAttachment/attachmentBuffer already use for journal
// attachments - a private bucket since nothing here needs a public URL.
const fs = require('fs');
const path = require('path');
const db = require('../db');
const { createStorageClient, uploadFile, deleteFile, downloadFile, generateKey } = require('./storage');

const RECEIPTS_BUCKET = 'accounting-receipts';
const RECEIPTS_DIR = path.join(__dirname, '..', 'public', 'uploads', 'accounting-receipts');
if (!createStorageClient() && !fs.existsSync(RECEIPTS_DIR)) {
  try {
    fs.mkdirSync(RECEIPTS_DIR, { recursive: true });
  } catch (err) {
    console.error(`Could not create local upload directory ${RECEIPTS_DIR}:`, err.message);
  }
}

// A real request: "Filter button for date range, purchases/income."
async function listTransactions({ startDate, endDate, type, receiptOnly } = {}) {
  const conditions = [];
  const params = [];
  if (startDate) {
    conditions.push('t.transaction_date >= ?');
    params.push(startDate);
  }
  if (endDate) {
    conditions.push('t.transaction_date <= ?');
    params.push(endDate);
  }
  if (type) {
    conditions.push('t.type = ?');
    params.push(type);
  }
  if (receiptOnly) conditions.push('t.receipt_key IS NOT NULL');
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT t.*, c.name AS category_name
       FROM accounting_transactions t
       LEFT JOIN event_accounting_categories c ON c.id = t.accounting_category_id
       ${where}
       ORDER BY t.transaction_date DESC, t.id DESC`
    )
    .all(...params);
}

async function getTransaction(id) {
  return db.prepare('SELECT * FROM accounting_transactions WHERE id = ?').get(id);
}

async function createTransaction({ type, name, transactionDate, amountCents, accountingCategoryId }) {
  return (
    await db
      .prepare(
        `INSERT INTO accounting_transactions (type, name, transaction_date, amount_cents, accounting_category_id)
         VALUES (?, ?, ?, ?, ?) RETURNING id`
      )
      .get(type, name, transactionDate, amountCents, accountingCategoryId || null)
  ).id;
}

async function updateTransactionCategory(id, accountingCategoryId) {
  await db
    .prepare('UPDATE accounting_transactions SET accounting_category_id = ?, updated_at = now_text() WHERE id = ?')
    .run(accountingCategoryId || null, id);
}

// A real request: "Be able to add transactions to an accounting
// category" (Category/Fiscal Year page) - the checked transactions are
// filed under this category; ones that were in it and got unchecked go
// back to Uncategorized.
async function setCategoryTransactions(categoryId, transactionIds) {
  const ids = [...new Set((transactionIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const current = (await db.prepare('SELECT id FROM accounting_transactions WHERE accounting_category_id = ?').all(categoryId)).map((r) => r.id);
  for (const id of current) if (!ids.includes(id)) await updateTransactionCategory(id, null);
  for (const id of ids) if (!current.includes(id)) await updateTransactionCategory(id, categoryId);
}

async function deleteTransaction(id) {
  const txn = await getTransaction(id);
  if (!txn) return;
  await db.prepare('DELETE FROM accounting_transactions WHERE id = ?').run(id);
  if (txn.receipt_key) await removeReceiptFile(txn.receipt_key);
}

async function removeReceiptFile(key) {
  const client = createStorageClient();
  if (client) return deleteFile(client, RECEIPTS_BUCKET, key);
  const filePath = path.join(RECEIPTS_DIR, key);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
}

// The receipt-upload popup: "When you click this icon a popup occurs and
// allows you to upload an image of your receipt. And save." Replaces
// any previously-attached receipt rather than keeping both around.
async function storeReceiptFile(file) {
  const client = createStorageClient();
  if (client) return uploadFile(client, RECEIPTS_BUCKET, file.buffer, file.originalname, file.mimetype);
  const key = generateKey(file.originalname);
  fs.writeFileSync(path.join(RECEIPTS_DIR, key), file.buffer);
  return key;
}

async function setTransactionReceipt(id, key, name, contentType) {
  const txn = await getTransaction(id);
  if (!txn) return false;
  if (txn.receipt_key && txn.receipt_key !== key) await removeReceiptFile(txn.receipt_key);
  await db
    .prepare('UPDATE accounting_transactions SET receipt_key = ?, receipt_name = ?, receipt_content_type = ?, updated_at = now_text() WHERE id = ?')
    .run(key, name, contentType, id);
  return true;
}

async function saveReceipt(id, file) {
  const txn = await getTransaction(id);
  if (!txn) return;
  const key = await storeReceiptFile(file);
  await setTransactionReceipt(id, key, file.originalname, file.mimetype);
}

// Receipts uploaded on their own (Receipts page > Add Receipt) wait in
// accounting_receipts until they are linked to a transaction.
async function listUnlinkedReceipts() {
  return db.prepare('SELECT * FROM accounting_receipts ORDER BY created_at DESC, id DESC').all();
}

async function getUnlinkedReceipt(id) {
  return db.prepare('SELECT * FROM accounting_receipts WHERE id = ?').get(id);
}

async function addUnlinkedReceipt(file, label) {
  const key = await storeReceiptFile(file);
  return (
    await db
      .prepare('INSERT INTO accounting_receipts (receipt_key, receipt_name, receipt_content_type, label) VALUES (?, ?, ?, ?) RETURNING id')
      .get(key, file.originalname, file.mimetype, label || null)
  ).id;
}

async function deleteUnlinkedReceipt(id) {
  const r = await getUnlinkedReceipt(id);
  if (!r) return false;
  await db.prepare('DELETE FROM accounting_receipts WHERE id = ?').run(id);
  await removeReceiptFile(r.receipt_key);
  return true;
}

// Moves an uploaded receipt onto a transaction (replacing any receipt it
// already had).
async function linkReceipt(receiptId, transactionId) {
  const r = await getUnlinkedReceipt(receiptId);
  if (!r || !(await getTransaction(transactionId))) return false;
  await setTransactionReceipt(transactionId, r.receipt_key, r.receipt_name, r.receipt_content_type);
  await db.prepare('DELETE FROM accounting_receipts WHERE id = ?').run(receiptId);
  return true;
}

async function receiptBuffer(key) {
  if (!key) return null;
  const client = createStorageClient();
  if (client) return downloadFile(client, RECEIPTS_BUCKET, key);
  const filePath = path.join(RECEIPTS_DIR, key);
  return fs.existsSync(filePath) ? fs.readFileSync(filePath) : null;
}

module.exports = {
  setCategoryTransactions,
  listTransactions,
  getTransaction,
  createTransaction,
  updateTransactionCategory,
  deleteTransaction,
  saveReceipt,
  receiptBuffer,
  listUnlinkedReceipts,
  getUnlinkedReceipt,
  addUnlinkedReceipt,
  deleteUnlinkedReceipt,
  linkReceipt,
  RECEIPTS_BUCKET,
};
