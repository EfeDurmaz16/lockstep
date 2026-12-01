fetch('https://api.example.com/v1/events', {
  method: 'POST',
  headers: {
    Authorization: 'Bearer sk_test_123',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify([{
    type: 'a'
  }, {
    type: 'b',
    n: 2
  }])
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
