fetch('https://api.example.com/v1/flags', {
  method: 'POST',
  headers: {
    Authorization: 'Bearer sk_test_123',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    enabled: true,
    archived: false,
    deleted_at: null
  })
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
