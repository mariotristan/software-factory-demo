import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, routes } from '../src/orders.js';

test('create then get returns same order', () => {
  const store = createStore();
  const order = store.create([{ sku: 'A', price: 10, qty: 1 }]);
  assert.deepEqual(store.get(order.id), order);
});

test('total is sum of price*qty', () => {
  const store = createStore();
  const order = store.create([
    { sku: 'A', price: 10, qty: 2 },
    { sku: 'B', price: 5, qty: 1 },
  ]);
  assert.equal(order.total, 25);
});

test('GET unknown id returns 404', () => {
  const handle = routes(createStore());
  assert.equal(handle('GET', '/orders/nope', {}).status, 404);
});

test('POST /orders returns 201 with id', () => {
  const handle = routes(createStore());
  const res = handle('POST', '/orders', { items: [{ sku: 'A', price: 10, qty: 1 }] });
  assert.equal(res.status, 201);
  assert.equal(res.body.id, 'o1');
});
