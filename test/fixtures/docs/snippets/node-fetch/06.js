fetch('https://api.example.com/v1/orders', {
  method: 'POST',
  headers: {
    Authorization: 'Bearer sk_test_123',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    customer: 'cus_123',
    items: [{
      sku: 'A-1',
      quantity: 2
    }, {
      sku: 'B-2',
      quantity: 1
    }],
    paid: false,
    note: null,
    total: 1999
  })
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
