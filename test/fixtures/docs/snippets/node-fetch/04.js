fetch('https://api.example.com/v1/customers/cus_123', {
  headers: {
    'X-Request-Id': 'req-42'
  }
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
