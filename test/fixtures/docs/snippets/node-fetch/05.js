fetch('https://api.example.com/v1/customers', {
  method: 'POST',
  headers: {
    Authorization: 'Bearer sk_test_123',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    name: 'Ada Lovelace',
    email: 'ada@example.com'
  })
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
