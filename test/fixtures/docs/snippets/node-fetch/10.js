fetch('https://api.example.com/v1/customers/cus_123', {
  method: 'PUT',
  headers: {
    Authorization: 'Bearer sk_test_123',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    name: 'Ada',
    metadata: {
      tier: 'gold',
      score: 9.5
    }
  })
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
