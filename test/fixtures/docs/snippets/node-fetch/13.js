fetch('https://api.example.com/v1/batch', {
  method: 'DELETE',
  headers: {
    Authorization: 'Bearer sk_test_123',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    ids: ['a', 'b', 'c']
  })
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
