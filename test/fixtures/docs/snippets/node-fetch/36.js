fetch('https://api.example.com/v1/customers/cus_9', {
  method: 'PUT',
  headers: {
    'Idempotency-Key': 'idem-123',
    Authorization: 'Bearer sk_test_123',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    name: 'Grace'
  })
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
