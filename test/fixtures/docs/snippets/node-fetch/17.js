fetch('https://api.example.com/v1/messages', {
  method: 'POST',
  headers: {
    Authorization: 'Bearer sk_test_123',
    'Content-Type': 'text/plain'
  },
  body: 'hello world'
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
