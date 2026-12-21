export function createStore() {
  const orders = new Map();
  let next = 1;
  return {
    create(items) {
      const id = `o${next++}`;
      const total = items.reduce((sum, i) => sum + i.price * i.qty, 0);
      const order = { id, items, total };
      orders.set(id, order);
      return order;
    },
    get(id) {
      return orders.get(id);
    },
  };
}

export function routes(store) {
  return (method, path, body) => {
    if (method === 'POST' && path === '/orders') {
      return { status: 201, body: store.create(body.items ?? []) };
    }
    const match = path.match(/^\/orders\/([^/]+)$/);
    if (method === 'GET' && match) {
      const order = store.get(match[1]);
      return order
        ? { status: 200, body: order }
        : { status: 404, body: { error: 'not found' } };
    }
    return { status: 404, body: { error: 'not found' } };
  };
}
