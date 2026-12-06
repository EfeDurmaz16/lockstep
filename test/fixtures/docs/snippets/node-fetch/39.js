fetch('https://api.example.com/v2/orders/ord_9/items', {
  method: 'POST',
  headers: {
    Authorization: 'Bearer sk_test_123',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    sku: 'X',
    quantity: 1,
    options: {
      gift: true
    }
  })
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
