fetch('https://api.example.com/v1/forms', {
  method: 'POST',
  headers: {
    Authorization: 'Bearer sk_test_123',
    'Content-Type': 'application/x-www-form-urlencoded'
  },
  body: new URLSearchParams({
    expr: 'a&b=c+d',
    name: 'x'
  })
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
