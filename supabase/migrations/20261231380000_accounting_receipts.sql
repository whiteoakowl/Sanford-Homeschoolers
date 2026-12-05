-- A real request: "Receipts, there should be an add a receipt button on
-- that page and be able to link it to a transaction. Transaction page be
-- able to link a receipt that has been uploaded. Should be able to take a
-- picture of the receipt or upload the image or pdf file."
-- A receipt uploaded without a transaction waits here until it is linked;
-- linking moves it onto accounting_transactions' own receipt columns.
create table if not exists accounting_receipts (
  id integer generated always as identity primary key,
  receipt_key text not null,
  receipt_name text,
  receipt_content_type text,
  label text,
  created_at text not null default now_text()
);
